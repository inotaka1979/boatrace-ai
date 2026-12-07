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
  sz  本番 ST − 展示 ST [合計, 絶対値の合計, 件数]（展示と本番のスタートのズレ。2026-12-08 から版 2 の欄 = 上流だけから）
  pt・sc・ex  日和式の評価の元（下の「日和式の評価」）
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
  * 手元に解析版 2 の結果がある日は、手元で畳む（ここでは取らない。ただし選手の版 2 の欄は、2 日前になってから
    上流で足す）。前の日は手元に任せる（2 日前より前だけ取る）。

モーターの入れ替え (2026-12-05):
  * その日の番組表で、その場のモーター 2 連率が 0 の艇が半分以上（12 艇以上のうち）= その場でモーターを入れ替えた
    （入れ替えた後の最初の節は、2 連率が 0 のまま配られる）。入れ替えの日 (motor_epoch) より前の日のモーターは数えない。
    時の順に足している時（今日の分）は、その場のモーターの数字を消してから足す。60 日以内の 0 の日は同じ入れ替え。
  * モーターの版 (motor_v) が古い集計は、手元に残っている日からモーターだけを作り直す（それまでは入れ替えを見ていなかった）。

日和式の評価 (2026-12-08。選手の集計の版 RACER_V = 2):
  * 選手の版 2 の欄 (RACER_V2_KEYS): pt コース別の着順点 [合計, 出走]（1 着 10・2 着 8・3 着 6・4 着 4・5 着 2・6 着 1。
    勝率 = 合計 ÷ 出走）、sc コース別の本番 ST [合計, 件数]、ex 展示タイム 1 位 [回数, そのうち 1 着]（展示タイムが
    5 艇以上にあるレースの最も速い艇。同タイムは全部 1 位）、sz（展示 ST とのズレ。版 1 から移した）。どれも件数を
    自分で持つので、足した日がほかの欄と違っても値はずれない。
  * これらの欄は、上流の過去日のファイル（results と previews）だけから足す（手元の previews は、展示の入ったレースが
    1 日の 1 割ほどしか無い日が多い）。手元で畳む日（前の日）は、ほかの欄とモーターだけを足し (part="base")、
    版 2 の欄は 2 日前になってから上流で足す。足した日は processed_r に記録する（processed の中だけ）。
  * 版が違う集計は、これらの欄だけを消して足し直す（ほかの欄・モーター・processed はそのまま。画面の 12 か月の
    コース成績などは、作り直しの間も変わらない）。
  * 版 2 の欄と processed_r は、view の窓の中だけに残す（窓の外の月からは消す。prune_v2_outside_window）。
  * view の評価: 順位で SS = 上位 3%・S = 10%・A = 30%・B = 60%・C = それ以下（同じ値は同じ評価）。勝率・平均 ST・
    ST のズレ（展示と本番の差の絶対値の平均。小さいほど上）・展示タイム 1 位の時の 1 着率は全選手で、コース別の勝率・
    平均 ST はそのコースの全選手で比べる。モーターは場ごとに、初卸から（入れ替えの日から。分からない場は集計の始めから）の
    2 連率で比べる。出走などが少ない選手・モーターは評価を付けない。
  * 窓の中で processed_r の日が RANK_MIN_DAYS に満たない間（作り直しの途中）は、view に勝率などの欄も評価も出さない
    (window.ranked = false)。

    python3 scripts/aggregate_racer_stats.py [--data data] [--today YYYYMMDD] [--backfill-sec 秒 | --no-backfill]
"""

from __future__ import annotations

import argparse
import bisect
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
RACER_V = 2                    # 選手の集計の版（2 = 着順点・コース別 ST・展示タイム 1 位を数える）
RACER_V2_KEYS = ("pt", "sc", "ex", "sz")  # 版 2 の欄（上流の過去日だけから足す。版が変わったら、消して足し直す）
PLACE_POINTS = {1: 10, 2: 8, 3: 6, 4: 4, 5: 2, 6: 1}  # 勝率の着順点
EX_MIN_BOATS = 5               # 展示タイム 1 位を決めるのは、展示タイムが 5 艇以上にあるレースだけ
# 評価: 自分より良い値の数の割合が 3% 未満 = SS、10% 未満 = S、30% 未満 = A、60% 未満 = B、それ以外 = C
RANK_CUTS = ((0.03, "SS"), (0.10, "S"), (0.30, "A"), (0.60, "B"))
RANK_MIN_DAYS = 300            # 選手の窓に畳んだ日がこれより少ない間（作り直しの途中）は評価を付けない
MIN_RANK_STARTS = 30           # 勝率: 出走 30 以上
MIN_RANK_COURSE_STARTS = 10    # コース別の勝率: そのコースの出走 10 以上
MIN_RANK_ST = 30               # 平均 ST: 30 件以上
MIN_RANK_COURSE_ST = 10        # コース別の平均 ST: 10 件以上
MIN_RANK_SZ = 20               # 展示と本番の ST のズレ: 20 件以上
MIN_RANK_EX = 10               # 展示タイム 1 位の時の 1 着率: 1 位 10 回以上
MIN_RANK_MOTOR = 20            # モーターの 2 連率: 出走 20 以上（場ごとに比べる）


def _load(path: str):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, json.JSONDecodeError):
        return None


def _empty_stats() -> dict:
    return {"version": 1, "processed": {}, "racers": {}, "motors": {}, "motor_v": MOTOR_V, "motor_epoch": {},
            "motor_last": "", "racer_v": RACER_V, "processed_r": {}}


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


def fastest_exhibition(pv: dict | None) -> set:
    """1 レースの展示（艇番 → 値）で、展示タイムが最も速い艇番（同タイムは全部）。5 艇に満たなければ空。"""
    ets = {}
    for k, b in (pv or {}).items():
        et = (b or {}).get("racer_exhibition_time") if isinstance(b, dict) else None
        if isinstance(et, bool) or not isinstance(et, (int, float)) or not 0 < et < 10:
            continue
        try:
            ets[int(k)] = round(float(et), 2)
        except (TypeError, ValueError):
            continue
    if len(ets) < EX_MIN_BOATS:
        return set()
    best = min(ets.values())
    return {bn for bn, et in ets.items() if et == best}


FOLD_PARTS = ("all", "base", "v2", "motors")


def fold_day(stats: dict, date: str, results: dict, previews: dict | None, programs: dict | None,
             part: str = "all") -> int:
    """1 日分を月別集計に足す。足したレース数を返す。part:
      all    = 全部（上流の過去日で、まだ畳んでいない日）
      base   = 選手の版 2 の欄 (RACER_V2_KEYS) のほか全部（手元の日。版 2 の欄は後で上流から足す）
      v2     = 選手の版 2 の欄だけ（ほかの欄・モーター・入れ替えの記録には触らない）
      motors = モーターだけ（モーターの作り直し）
    """
    if part not in FOLD_PARTS:
        raise ValueError(part)
    do_motors, do_v1, do_v2 = part != "v2", part in ("all", "base"), part in ("all", "v2")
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
    if do_motors:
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
        fastest = fastest_exhibition(pv)
        n += 1
        ep = epochs.get(str(sid))
        for b in boats:
            place = b["racer_place_number"]
            course = b.get("racer_course_number")
            bn = b.get("racer_boat_number")
            # モーター（programs が残っている日だけ。その場で入れ替えた日より前は数えない）
            mno = motor_idx.get((sid, rno, bn))
            if mno and do_motors and not (ep and date < ep):
                mv = _vec(motors.setdefault(str(sid), {}).setdefault(str(mno), {}), month, 4)
                _bump(mv, [(0, 1), (1, place == 1), (2, place <= 2), (3, place <= 3)])
            if not (do_v1 or do_v2):
                continue
            rid = b.get("racer_number")
            if not rid or not isinstance(course, int) or not 1 <= course <= 6:
                continue
            ent = racers.setdefault(str(rid), {"m": {}})
            m = ent["m"].setdefault(month, {})
            st = b.get("racer_start_timing")
            kind = b.get("racer_start_kind")
            st_ok = kind not in ("F", "L") and isinstance(st, (int, float))
            if do_v2:
                # 版 2 の欄: 着順点 [合計, 出走]・コース別の本番 ST・展示タイム 1 位・展示 ST とのズレ
                pv2 = _vec(m.setdefault("pt", {}), str(course), 2)
                _bump(pv2, [(0, PLACE_POINTS.get(place, 0)), (1, 1)])
                if st_ok:
                    cs = _vec(m.setdefault("sc", {}), str(course), 2)
                    cs[0] = round(cs[0] + st, 4)
                    cs[1] += 1
                    ex = (pv.get(str(bn)) or {}).get("racer_start_timing")
                    if isinstance(ex, (int, float)) and 0 <= ex < 1:
                        zv = _vec(m, "sz", 3)
                        d = st - ex
                        zv[0] = round(zv[0] + d, 4)
                        zv[1] = round(zv[1] + abs(d), 4)
                        zv[2] += 1
                if bn in fastest:
                    _bump(_vec(m, "ex", 2), [(0, 1), (1, place == 1)])
            if not do_v1:
                continue
            if b.get("racer_name"):
                ent["name"] = re.sub(r"\s+", " ", str(b["racer_name"]).replace("　", " ")).strip()
            cv = _vec(m.setdefault("c", {}), str(course), 4)
            _bump(cv, [(0, 1), (1, place == 1), (2, place <= 2), (3, place <= 3)])
            if tech:
                if place == 1:
                    kw = m.setdefault("kw", {}).setdefault(str(course), {})
                    kw[str(tech)] = kw.get(str(tech), 0) + 1
                elif course == 1 and winner is not None:
                    l1 = m.setdefault("l1", {})
                    l1[str(tech)] = l1.get(str(tech), 0) + 1
            sv = _vec(m, "st", 4)
            if kind == "F":
                sv[2] += 1
            elif kind == "L":
                sv[3] += 1
            elif st_ok:
                sv[0] = round(sv[0] + st, 4)
                sv[1] += 1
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


def prune_v2_outside_window(stats: dict, today: datetime.date) -> bool:
    """選手の版 2 の欄と processed_r は、view の窓（直近 VIEW_MONTHS か月）の中だけに残す。何か消したら True。

    窓の外の月は view に使わず、上流の後追いもしない（足し直さない）。集計 (racer_stats.json) を大きくしないため。
    """
    first = min(_months_back(today, VIEW_MONTHS))
    removed = False
    for ent in stats.get("racers", {}).values():
        months = ent.get("m", {})
        for mk in [k for k in months if k < first]:
            m = months[mk]
            for k in RACER_V2_KEYS:
                if k in m:
                    del m[k]
                    removed = True
            if not m:
                del months[mk]
    pr = stats.get("processed_r") or {}
    for d in [d for d in pr if d[:6] < first]:
        del pr[d]
        removed = True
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


def _letter(share: float) -> str:
    for cut, letter in RANK_CUTS:
        if share < cut:
            return letter
    return "C"


def rank_letters(values: dict, higher_better: bool) -> dict:
    """{鍵: 値} → {鍵: 'SS' | 'S' | 'A' | 'B' | 'C'}。自分より良い値の数の割合で決める（同じ値は同じ評価）。"""
    xs = sorted(values.values())
    n = len(xs)
    out = {}
    for k, v in values.items():
        better = n - bisect.bisect_right(xs, v) if higher_better else bisect.bisect_left(xs, v)
        out[k] = _letter(better / n)
    return out


def _sum_into(acc: list, v) -> None:
    for i, x in enumerate(v if isinstance(v, list) else []):
        if i < len(acc):
            acc[i] += x


def _ranked_view(racers: dict, sums: dict) -> None:
    """日和式の欄と評価を view の選手に足す（窓の中で版 2 の欄をそろえた時だけ呼ぶ）。

    sums: 選手 → {"pt": {コース: [点, 出走]}, "sc": {コース: [合計, 件数]}, "ex": [回数, 1 着],
                  "st": 本番 ST [合計, 件数, …], "sz": 展示との差 [合計, 絶対値の合計, 件数]}
      w   [勝率, 評価]（全コース）            cw  {コース: [勝率, 評価]}
      cst {コース: [平均 ST, 評価]}            sr  平均 ST の評価 / zr  ST のズレ（展示との差の絶対値の平均）の評価
      ex  [展示タイム 1 位の回数, そのうち 1 着, 評価]
    評価は、出走などが足りる選手の中の順位（足りない選手は None。sr / zr は欄ごと無し）。
    """
    cand = {"w": {}, "st": {}, "sz": {}, "ex": {}}
    cand_cw, cand_cs = {}, {}
    for rid, out in racers.items():
        s = sums.get(rid) or {}
        pt, sc, ex = s.get("pt") or {}, s.get("sc") or {}, s.get("ex") or [0, 0]
        pts, starts = sum(v[0] for v in pt.values()), sum(v[1] for v in pt.values())
        if starts:
            out["w"] = [round(pts / starts, 2), None]
            if starts >= MIN_RANK_STARTS:
                cand["w"][rid] = pts / starts
            out["cw"] = {}
            for cs, (p, n) in sorted(pt.items()):
                if n:
                    out["cw"][cs] = [round(p / n, 2), None]
                    if n >= MIN_RANK_COURSE_STARTS:
                        cand_cw.setdefault(cs, {})[rid] = p / n
        if any(n for _, n in sc.values()):
            out["cst"] = {}
            for cs, (tot, n) in sorted(sc.items()):
                if n:
                    out["cst"][cs] = [round(tot / n, 2), None]
                    if n >= MIN_RANK_COURSE_ST:
                        cand_cs.setdefault(cs, {})[rid] = tot / n
        if ex[0]:
            out["ex"] = [ex[0], ex[1], None]
            if ex[0] >= MIN_RANK_EX:
                cand["ex"][rid] = ex[1] / ex[0]
        st, sz = s.get("st") or [0, 0], s.get("sz") or [0, 0, 0]
        if st[1] >= MIN_RANK_ST:
            cand["st"][rid] = st[0] / st[1]
        if sz[2] >= MIN_RANK_SZ:
            cand["sz"][rid] = sz[1] / sz[2]
    for rid, letter in rank_letters(cand["w"], True).items():
        racers[rid]["w"][1] = letter
    for rid, letter in rank_letters(cand["st"], False).items():
        racers[rid]["sr"] = letter
    for rid, letter in rank_letters(cand["sz"], False).items():
        racers[rid]["zr"] = letter
    for rid, letter in rank_letters(cand["ex"], True).items():
        racers[rid]["ex"][2] = letter
    for cs, vals in cand_cw.items():
        for rid, letter in rank_letters(vals, True).items():
            racers[rid]["cw"][cs][1] = letter
    for cs, vals in cand_cs.items():
        for rid, letter in rank_letters(vals, False).items():
            racers[rid]["cst"][cs][1] = letter


def build_view(stats: dict, today: datetime.date) -> dict:
    """直近 VIEW_MONTHS か月（モーターは MOTOR_VIEW_MONTHS）で合算したアプリ用の小さい集計。"""
    months = set(_months_back(today, VIEW_MONTHS))
    mlist = sorted(months)
    # 窓の中で畳んだ日（上流に無い日 = 0 件の日は数えない）。rdays = 選手の版 2 の欄も畳んだ日
    days = sorted(d for d, v in stats.get("processed", {}).items() if d[:6] in months and v)
    rdays = [d for d, v in (stats.get("processed_r") or {}).items() if d[:6] in months and v]
    ranked = len(rdays) >= RANK_MIN_DAYS
    racers, sums = {}, {}
    for rid, ent in stats.get("racers", {}).items():
        c, kw, l1 = {}, {}, {}
        st = [0.0, 0, 0, 0]
        sz = [0.0, 0.0, 0]
        s2 = {"pt": {}, "sc": {}, "ex": [0, 0]}
        for mk, m in ent.get("m", {}).items():
            if mk not in months:
                continue
            for cs, v in (m.get("c") or {}).items():
                _sum_into(c.setdefault(cs, [0, 0, 0, 0]), v)
            for cs, d in (m.get("kw") or {}).items():
                acc = kw.setdefault(cs, {})
                for t, k in d.items():
                    acc[t] = acc.get(t, 0) + k
            for t, k in (m.get("l1") or {}).items():
                l1[t] = l1.get(t, 0) + k
            _sum_into(st, m.get("st"))
            _sum_into(sz, m.get("sz"))
            if ranked:
                for key in ("pt", "sc"):
                    for cs, v in (m.get(key) or {}).items():
                        _sum_into(s2[key].setdefault(cs, [0, 0]), v)
                _sum_into(s2["ex"], m.get("ex"))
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
        s2["st"], s2["sz"] = st, sz
        sums[rid] = s2
    if ranked:
        _ranked_view(racers, sums)
    mmonths = set(_months_back(today, MOTOR_VIEW_MONTHS))
    motors = {}
    for sid, sm in stats.get("motors", {}).items():
        since = {}  # 初卸から（入れ替えより前の日は数えていない）の [出走, 2 連対]
        for mno, mv in sm.items():
            acc = [0, 0, 0, 0]
            tot = [0, 0]
            for mk, v in mv.items():
                tot[0] += v[0]
                tot[1] += v[2]
                if mk in mmonths:
                    _sum_into(acc, v)
            if acc[0]:
                motors.setdefault(sid, {})[mno] = acc
            if tot[0] >= MIN_RANK_MOTOR:
                since[mno] = tot[1] / tot[0]
        # モーターの評価: 場ごとに、初卸からの 2 連率で比べる（出走 MIN_RANK_MOTOR 以上）。[出走…3 連対, 評価]
        if ranked and sid in motors:
            for mno, letter in rank_letters(since, True).items():
                if mno in motors[sid]:
                    motors[sid][mno].append(letter)
    return {
        "updated_at": utc_iso_seconds(),
        "window": {"racers": [mlist[0], mlist[-1]] if mlist else None, "racer_months": VIEW_MONTHS,
                   "motor_months": MOTOR_VIEW_MONTHS,
                   "days": len(days),
                   # 2026-12-06: 畳んだ日の最初と最後（選手詳細に集計の期間を出す。後追いの途中は from が窓の始めより後）
                   "from": days[0] if days else None, "to": days[-1] if days else None,
                   # 2026-12-08: 日和式の欄と評価（SS〜C）を出したか（版 2 の欄の作り直しの途中は出さない）
                   "ranked": ranked, "rank_days": len(rdays)},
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
    previews: {"races": [{"stadium", "race", "boats": {"艇番": {"racer_start_timing": 展示 ST,
              "racer_exhibition_time": 展示タイム}}}]}（上流は boats が配列）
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
                boats[str(b["racer_boat_number"])] = {"racer_start_timing": b.get("racer_start_timing"),
                                                      "racer_exhibition_time": b.get("racer_exhibition_time")}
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
        fold_day(stats, date, results, None, _load(os.path.join(data_dir, "programs", date + ".json")), part="motors")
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
    """view の窓（直近 VIEW_MONTHS か月）で、選手の版 2 の欄をまだ足していない日 (processed_r に無い日) を、上流の
    過去日のファイルで畳む（新しい日から）。ほかの欄も畳んだ日 (processed にある日) は版 2 の欄だけを足す
    (part="v2"。results と previews だけを取る)。まだ畳んでいない日は全部を畳む (part="all")。

    返り値: {"days": 畳んだ日, "missing": 上流に無い日（0 件で記録）, "error": 止めた日と理由 or None, "left": 残りの日数}
    """
    processed = stats.setdefault("processed", {})
    processed_r = stats.setdefault("processed_r", {})
    start = datetime.datetime.strptime(min(_months_back(today, VIEW_MONTHS)) + "01", "%Y%m%d").date()
    end = today - datetime.timedelta(days=BACKFILL_MIN_AGE_DAYS)
    todo = []
    d = end
    while d >= start:
        ymd = d.strftime("%Y%m%d")
        if ymd not in processed_r:
            todo.append(ymd)
        d -= datetime.timedelta(days=1)
    t0 = clock()

    def alive():
        return clock() - t0 < budget_sec + BACKFILL_GRACE_SEC

    done, missing, error = [], [], None
    for ymd in todo:
        if clock() - t0 >= budget_sec:
            break
        part = "v2" if ymd in processed else "all"
        got, timed_out = {}, False
        for kind in ("results", "previews") if part == "v2" else ("results", "previews", "programs"):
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
                processed.setdefault(ymd, 0)
                processed_r[ymd] = 0
                missing.append(ymd)
            continue  # まだ上流に出ていない日は、次の回に
        bad = next(((k, s) for k, (s, _) in got.items() if s not in (200, 404)), None)
        if bad:
            error = f"{ymd} {bad[0]} {bad[1]}"
            break  # 通信が失敗したら止める（畳んだ日の並びに穴を作らない。次の回にこの日から）
        r, p, g = upstream_to_local(res, got["previews"][1], got.get("programs", (None, None))[1])
        n = fold_day(stats, ymd, r, p, g, part=part)
        if part == "all":
            processed[ymd] = n
        processed_r[ymd] = n
        done.append(ymd)
    left = sum(1 for ymd in todo if ymd not in processed_r)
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
    # 2026-12-08: 選手の版 2 の欄は、版が違えば（または記録が processed の外にあれば）消して足し直す
    #   （ほかの欄・モーター・processed はそのまま）
    pr = stats.get("processed_r")
    racer_reset = (stats.get("racer_v") != RACER_V or not isinstance(pr, dict)
                   or any(d not in stats["processed"] for d in pr))
    if racer_reset:
        for ent in stats.get("racers", {}).values():
            for m in ent.get("m", {}).values():
                for k in RACER_V2_KEYS:
                    m.pop(k, None)
        stats["processed_r"] = {}
        stats["racer_v"] = RACER_V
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
        # 版 2 の欄は足さない（2 日前になってから、上流の過去日で足す）ので previews は読まない
        stats["processed"][date] = fold_day(stats, date, results, None,
                                            _load(os.path.join(data_dir, "programs", date + ".json")), part="base")
        folded.append(date)
    pruned = prune_v2_outside_window(stats, today)
    pruned = prune_months(stats, today) or pruned
    # processed は直近 MONTHS_KEPT か月ぶんだけ残す（集計から消えた月の記録は不要）
    cutoff = min(_months_back(today, MONTHS_KEPT))
    stats["processed"] = {d: v for d, v in stats["processed"].items() if d[:6] >= cutoff}
    # （processed_r は prune_v2_outside_window が窓の中だけにしている）

    view_path = os.path.join(db_dir, VIEW_FILE)

    def save_stats():
        stats["updated_at"] = utc_iso_seconds()
        atomic_write_json(stats_path, stats)

    back = None
    if folded or pruned or rebuilt is not None or racer_reset or not os.path.exists(stats_path):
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
    if racer_reset:
        out["racer_v2_reset"] = True
    out["ranked"] = view["window"]["ranked"]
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
