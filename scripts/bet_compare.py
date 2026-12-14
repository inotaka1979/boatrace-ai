#!/usr/bin/env python3
"""買い方ごとの的中率・回収率を、過去のレースで比べる（2026-12-15。裏ページ lab.html の元データ）。

  # 0) 確定オッズを取る（lamrongol/BoatraceOdds の公開データ。1 日 1 件ずつ。全券種）
  python3 scripts/bet_compare.py fetch-odds --from 20241201 --to 20261213 --out <odds_dir>
  # 1) アプリの実物の予想を、過去日に流す（3 連単 120 組の確率も書く。くわしくは scripts/fit_l2_weights.mjs の先頭）
  node scripts/fit_l2_weights.mjs features --up <dir> --form <state.json> --model <model.json> \\
       --from 20241201 --to 20261213 --out <rec.jsonl> --dist <rec.dist.f32>
  # 2) 買い方ごとに集計して、裏ページのデータを書く（--preclose = 締切前のオッズの控えでも確かめる）
  python3 scripts/bet_compare.py run --rec <rec.jsonl> --dist <rec.dist.f32> --up <dir> --odds <odds_dir> \\
       --preclose data/odds --note '<重みの説明>' --out data/lab/bet_compare.json

数え方:
  - 1 点 100 円。払戻は上流 (openapi) の結果の払戻（同着は全部）。返還（欠場など）は数えない。
  - 比べるレースは、6 艇が出て、確定オッズがそろっているレースだけ（どの買い方も同じレース）。
  - 期待値・人気順の買い方は「確定オッズ」（締切後の最終の値）で選ぶ。実際に見られるのは締切前のオッズなので、
    期待値で選ぶ買い方は、実際よりよく出る（締切後に分かる値で選んでいる）。
  - 集計はマス（買い方 × 場 × 月 × レースの判定）ごと。裏ページは選んだマスを足して出す。
"""
import argparse
import datetime
import json
import math
import os
import sys
import time
import urllib.request

import numpy as np

TRI = [(a, b, c) for a in range(1, 7) for b in range(1, 7) for c in range(1, 7) if len({a, b, c}) == 3]
EX = [(a, b) for a in range(1, 7) for b in range(1, 7) if a != b]
QU = [(a, b) for a in range(1, 7) for b in range(a + 1, 7)]
TRIO = [(a, b, c) for a in range(1, 7) for b in range(a + 1, 7) for c in range(b + 1, 7)]
TRI_IX = {t: i for i, t in enumerate(TRI)}
EX_IX = {t: i for i, t in enumerate(EX)}
QU_IX = {t: i for i, t in enumerate(QU)}
TRIO_IX = {t: i for i, t in enumerate(TRIO)}
# 3 連単 120 組 → 2 連単・2 連複・3 連複・単勝 への足し合わせ（行列）
M_EX = np.zeros((120, 30))
M_QU = np.zeros((120, 15))
M_TRIO = np.zeros((120, 20))
M_WIN = np.zeros((120, 6))
for i, (a, b, c) in enumerate(TRI):
    M_EX[i, EX_IX[(a, b)]] = 1
    M_QU[i, QU_IX[tuple(sorted((a, b)))]] = 1
    M_TRIO[i, TRIO_IX[tuple(sorted((a, b, c)))]] = 1
    M_WIN[i, a - 1] = 1

ODDS_URL = 'https://raw.githubusercontent.com/lamrongol/BoatraceOdds/gh-pages/docs/v3/{y}/{d}.json'
UA = 'boatrace-ai-bet-compare/1.0 (+https://github.com/inotaka1979/boatrace-ai)'

# 買い方。kind = 券種、label = 画面の名前、group = 画面の並びの組、odds = オッズを使う（人気順・期待値）
STRATEGIES = [
    ('W_top', 'win', '単勝 ◎ 1点', '単勝', False),
    ('W_top2', 'win', '単勝 ◎○ 2点', '単勝', False),
    ('W_b1', 'win', '単勝 1号艇 1点（比較用）', '単勝', False),
    ('W_fav', 'win', '単勝 1番人気 1点（比較用）', '単勝', True),
    ('W_ev12', 'win', '単勝 期待値1.2以上を全部', '単勝', True),
    ('X_p1', 'ex', '2連単 確率順 1点', '2連単', False),
    ('X_p3', 'ex', '2連単 確率順 3点', '2連単', False),
    ('X_p5', 'ex', '2連単 確率順 5点（アプリの既定）', '2連単', False),
    ('X_p8', 'ex', '2連単 確率順 8点', '2連単', False),
    ('X_nag', 'ex', '2連単 ◎1着流し 5点', '2連単', False),
    ('X_box3', 'ex', '2連単 上位3艇ボックス 6点', '2連単', False),
    ('X_fav5', 'ex', '2連単 人気順 5点（比較用）', '2連単', True),
    ('X_ev12', 'ex', '2連単 期待値1.2以上を全部', '2連単', True),
    ('Q_p1', 'qu', '2連複 確率順 1点', '2連複', False),
    ('Q_p3', 'qu', '2連複 確率順 3点', '2連複', False),
    ('Q_p5', 'qu', '2連複 確率順 5点', '2連複', False),
    ('Q_ev12', 'qu', '2連複 期待値1.2以上を全部', '2連複', True),
    ('T_p1', 'tri', '3連単 確率順 1点', '3連単', False),
    ('T_p5', 'tri', '3連単 確率順 5点', '3連単', False),
    ('T_p10', 'tri', '3連単 確率順 10点（アプリの既定）', '3連単', False),
    ('T_p20', 'tri', '3連単 確率順 20点', '3連単', False),
    ('T_f4', 'tri', '3連単 ◎-○▲-○▲△ 4点', '3連単', False),
    ('T_f6', 'tri', '3連単 ◎1着固定 2・3着○▲△ 6点', '3連単', False),
    ('T_nag', 'tri', '3連単 ◎1着流し 20点', '3連単', False),
    ('T_box3', 'tri', '3連単 上位3艇ボックス 6点', '3連単', False),
    ('T_box4', 'tri', '3連単 上位4艇ボックス 24点', '3連単', False),
    ('T_fav10', 'tri', '3連単 人気順 10点（比較用）', '3連単', True),
    ('T_mix10', 'tri', '3連単 予想と人気を混ぜた順 10点', '3連単', True),
    ('T_ev10', 'tri', '3連単 期待値1.0以上を全部', '3連単', True),
    ('T_ev12', 'tri', '3連単 期待値1.2以上を全部', '3連単', True),
    ('T_ev15', 'tri', '3連単 期待値1.5以上を全部', '3連単', True),
    ('R_p1', 'trio', '3連複 確率順 1点', '3連複', False),
    ('R_p3', 'trio', '3連複 確率順 3点', '3連複', False),
    ('R_p5', 'trio', '3連複 確率順 5点', '3連複', False),
    ('R_box4', 'trio', '3連複 上位4艇ボックス 4点', '3連複', False),
    ('R_ev12', 'trio', '3連複 期待値1.2以上を全部', '3連複', True),
]
# 2026-12-15: 「1 レース 1000 円を確率に比例して割り振る」買い方（id = 元の id + '_a'）。元の買い方の組に、
#   最低 100 円 + 残りを確率に比例（allocate）。組が 10 未満の買い方だけ（10 点以上だと 100 円ずつで割り振りにならない）。
#   アプリのレース詳細（src/reporting/lab_picks.js の labAllocate）と同じ割り振り。
ALLOC_BUDGET = 1000
ALLOC_IDS = ['W_top2', 'X_p3', 'X_p5', 'X_p8', 'X_box3', 'Q_p3', 'Q_p5', 'T_p5', 'T_f6', 'T_box3', 'R_p3', 'R_p5']
_BASE = {s[0]: s for s in STRATEGIES}
STRATEGIES = STRATEGIES + [(b + '_a', _BASE[b][1], _BASE[b][2] + ' 1000円を確率に比例', _BASE[b][3], False) for b in ALLOC_IDS]
TYPES = ['honmei', 'middle', 'ana']  # レースの判定（本命 / 混戦 / 穴）
MIX_A = 0.4  # 予想と人気を混ぜる時の、予想の重み（予想^a × (1/オッズ)^(1-a) の順。12-14 の調べで、選ぶ用の期間で決めた値）


def picks(sid, P, odds):
    """1 レースぶんの買い目。sid → 組の番号の配列（券種の並び）。P = 3 連単 120 組の確率。"""
    win = P @ M_WIN
    ex = P @ M_EX
    qu = P @ M_QU
    trio = P @ M_TRIO
    rank = [int(x) + 1 for x in np.argsort(-win, kind='stable')]  # ◎○▲△…（艇番）
    m1, m2, m3, m4 = rank[0], rank[1], rank[2], rank[3]
    top = lambda arr, n: [int(x) for x in np.argsort(-arr, kind='stable')[:n]]
    o = {}
    o['W_top'] = [m1 - 1]
    o['W_top2'] = [m1 - 1, m2 - 1]
    o['W_b1'] = [0]
    o['X_p1'], o['X_p3'], o['X_p5'], o['X_p8'] = (top(ex, n) for n in (1, 3, 5, 8))
    o['X_nag'] = [EX_IX[(m1, b)] for b in range(1, 7) if b != m1]
    o['X_box3'] = [EX_IX[(a, b)] for a in (m1, m2, m3) for b in (m1, m2, m3) if a != b]
    o['Q_p1'], o['Q_p3'], o['Q_p5'] = (top(qu, n) for n in (1, 3, 5))
    o['T_p1'], o['T_p5'], o['T_p10'], o['T_p20'] = (top(P, n) for n in (1, 5, 10, 20))
    o['T_f4'] = [TRI_IX[(m1, b, c)] for b in (m2, m3) for c in (m2, m3, m4) if c != b]
    o['T_f6'] = [TRI_IX[(m1, b, c)] for b in (m2, m3, m4) for c in (m2, m3, m4) if c != b]
    o['T_nag'] = [TRI_IX[(m1, b, c)] for b in range(1, 7) for c in range(1, 7) if len({m1, b, c}) == 3]
    o['T_box3'] = [TRI_IX[t] for t in TRI if set(t) <= {m1, m2, m3}]
    o['T_box4'] = [TRI_IX[t] for t in TRI if set(t) <= {m1, m2, m3, m4}]
    o['R_p1'], o['R_p3'], o['R_p5'] = (top(trio, n) for n in (1, 3, 5))
    o['R_box4'] = [TRIO_IX[t] for t in TRIO if set(t) <= {m1, m2, m3, m4}]
    # オッズを使う買い方（確定オッズ。無い組は買わない）
    ow, ox, oq, ot, oc = odds['win'], odds['ex'], odds['q'], odds['tri'], odds['trio']
    fin = lambda a: np.where(np.isfinite(a) & (a > 0), a, np.inf)
    o['W_fav'] = [int(np.argmin(fin(ow)))]
    o['X_fav5'] = [int(x) for x in np.argsort(fin(ox), kind='stable')[:5]]
    o['T_fav10'] = [int(x) for x in np.argsort(fin(ot), kind='stable')[:10]]
    with np.errstate(divide='ignore', invalid='ignore'):
        mix = np.where(np.isfinite(ot) & (ot > 0) & (P > 0), MIX_A * np.log(np.maximum(P, 1e-12)) - (1 - MIX_A) * np.log(ot), -np.inf)
    o['T_mix10'] = [int(x) for x in np.argsort(-mix, kind='stable')[:10]]
    ev = lambda p, od, th: [int(x) for x in np.where(np.isfinite(od) & (p * np.nan_to_num(od, nan=0.0) >= th))[0]]
    o['W_ev12'] = ev(win, ow, 1.2)
    o['X_ev12'] = ev(ex, ox, 1.2)
    o['Q_ev12'] = ev(qu, oq, 1.2)
    o['T_ev10'] = ev(P, ot, 1.0)
    o['T_ev12'] = ev(P, ot, 1.2)
    o['T_ev15'] = ev(P, ot, 1.5)
    o['R_ev12'] = ev(trio, oc, 1.2)
    # 金額を割り振る買い方（元の買い方の組 + 口数）
    probs = {'win': win, 'ex': ex, 'qu': qu, 'tri': P, 'trio': trio}
    kinds = {s[0]: s[1] for s in STRATEGIES}
    for b in ALLOC_IDS:
        ixs = o[b]
        o[b + '_a'] = (ixs, allocate([probs[kinds[b]][i] for i in ixs], ALLOC_BUDGET // 100))
    return o


def allocate(probs, units):
    """100 円の口数を組に割り振る。1 組に最低 1 口、残りを確率に比例（端数は小数部の大きい順、同じなら前の組）。
    口数が組の数以下なら、確率の高い順に 1 口ずつ（残りは 0 口）。src/reporting/lab_picks.js の labAllocate と同じ。"""
    p = [float(x) for x in probs]
    n = len(p)
    out = [0] * n
    units = int(units)
    if n == 0 or units <= 0:
        return out
    if units <= n:
        for i in sorted(range(n), key=lambda i: -p[i])[:units]:
            out[i] = 1
        return out
    rest = units - n
    tot = 0.0
    for x in p:
        tot += x if x > 0 else 0.0
    share = [(rest * (x if x > 0 else 0.0)) / tot if tot > 0 else rest / n for x in p]
    used = 0
    for i, x in enumerate(share):
        f = math.floor(x + 1e-9)
        out[i] = 1 + f
        used += f
    frac = [x - math.floor(x + 1e-9) for x in share]
    for i in sorted(range(n), key=lambda i: -frac[i])[:rest - used]:
        out[i] += 1
    return out


def winners(res):
    """結果の払戻 → 券種ごとに {組の番号: 払戻（100 円あたり）}。同着は全部。"""
    pay = res.get('payouts') or {}
    out = {'win': {}, 'ex': {}, 'qu': {}, 'tri': {}, 'trio': {}}

    def add(kind, ix, amount):
        if ix is not None and amount:
            out[kind][ix] = out[kind].get(ix, 0) + int(amount)

    for e in pay.get('win') or []:
        try:
            add('win', int(e['combination']) - 1, e.get('payout') or e.get('amount'))
        except (ValueError, KeyError, TypeError):
            pass
    for key, kind, sep, ixmap, ordered in (('exacta', 'ex', '-', EX_IX, True), ('quinella', 'qu', '=', QU_IX, False),
                                           ('trifecta', 'tri', '-', TRI_IX, True), ('trio', 'trio', '=', TRIO_IX, False)):
        for e in pay.get(key) or []:
            try:
                t = tuple(int(x) for x in str(e['combination']).split(sep))
            except (ValueError, KeyError, TypeError):
                continue
            if not ordered:
                t = tuple(sorted(t))
            add(kind, ixmap.get(t), e.get('payout') or e.get('amount'))
    return out


def load_odds(odds_dir, d):
    fn = os.path.join(odds_dir, d + '.npz')
    if not os.path.exists(fn):
        return None
    z = np.load(fn)
    return {int(k): {n: z[n][q] for n in ('win', 'ex', 'q', 'tri', 'trio')} for q, k in enumerate(z['keys'])}


def odds_ok(od):
    return (od is not None and np.all(np.isfinite(od['win']) & (od['win'] > 0)) and np.isfinite(od['tri']).sum() >= 100
            and np.isfinite(od['ex']).sum() >= 25 and np.isfinite(od['q']).sum() >= 12 and np.isfinite(od['trio']).sum() >= 16)


def boot_ci(days_stake, days_pay, reps=1000, seed=1):
    """日単位のブートストラップで、回収率の 95% 区間。"""
    s = np.asarray(days_stake, float)
    p = np.asarray(days_pay, float)
    keep = s > 0
    s, p = s[keep], p[keep]
    if len(s) < 10:
        return None
    rng = np.random.default_rng(seed)
    ix = rng.integers(0, len(s), size=(reps, len(s)))
    r = p[ix].sum(1) / s[ix].sum(1)
    return [round(float(np.quantile(r, 0.025)), 3), round(float(np.quantile(r, 0.975)), 3)]


PRE_IDS = ['W_top', 'W_b1', 'W_fav', 'W_ev12', 'X_p5', 'X_fav5', 'X_ev12', 'T_p10', 'T_fav10', 'T_ev10', 'T_ev12', 'T_ev15']


def load_preclose(odds_dir, d):
    """リポジトリの data/odds/YYYYMMDD.json のうち、締切前に取った分（_backfilled の無い行）。単勝・2 連単・3 連単。"""
    fn = os.path.join(odds_dir, d + '.json')
    if not os.path.exists(fn):
        return {}
    out = {}
    for r in (json.load(open(fn, encoding='utf-8')).get('odds') or []):
        if r.get('_backfilled') or not r.get('win') or not r.get('exacta') or not r.get('trifecta'):
            continue
        f = lambda v: float(v) if isinstance(v, (int, float)) and v > 0 else np.nan
        w = r['win']
        out[int(r['stadium']) * 100 + int(r['race'])] = {
            'win': np.array([f(w.get(str(i))) for i in range(1, 7)]),
            'ex': np.array([f(r['exacta'].get('%d-%d' % t)) for t in EX]),
            'tri': np.array([f(r['trifecta'].get('%d-%d-%d' % t)) for t in TRI]),
            'q': np.full(15, np.nan), 'trio': np.full(20, np.nan),
        }
    return out


def run_preclose(a, rec, dist):
    """締切前のオッズ（アプリの取得の控え）がある日だけで、オッズを使う買い方を確かめる。"""
    names = {s[0]: s[2] for s in STRATEGIES}
    kinds = {s[0]: s[1] for s in STRATEGIES}
    acc = {k: {'races': 0, 'pts': 0, 'hits': 0, 'pay': 0, 'days': {}} for k in PRE_IDS}
    cur, res_by, pre_by = None, {}, {}
    for r, P in zip(rec, dist):
        if len(r['b']) != 6:
            continue
        if r['d'] != cur:
            cur = r['d']
            p = os.path.join(a.up, 'results', cur + '.json')
            rj = json.load(open(p, encoding='utf-8')) if os.path.exists(p) else {}
            res_by = {(x['race_stadium_number'], x['race_number']): x for x in rj.get('results') or []}
            pre_by = load_preclose(a.preclose, cur)
        od = pre_by.get(r['s'] * 100 + r['r'])
        res = res_by.get((r['s'], r['r']))
        if od is None or res is None or not (P.sum() > 0.99):
            continue
        if not (np.all(np.isfinite(od['win'])) and np.isfinite(od['tri']).sum() >= 100 and np.isfinite(od['ex']).sum() >= 25):
            continue
        win = winners(res)
        if not win['tri']:
            continue
        pk = picks(None, P.astype(np.float64) / P.sum(), od)
        for k in PRE_IDS:
            ixs = pk.get(k) or []
            if not ixs:
                continue
            pay = sum(win[kinds[k]].get(i, 0) for i in ixs)
            x = acc[k]
            x['races'] += 1
            x['pts'] += len(ixs)
            x['hits'] += 1 if pay else 0
            x['pay'] += pay
            dd = x['days'].setdefault(r['d'], [0, 0])
            dd[0] += len(ixs) * 100
            dd[1] += pay
    rows = []
    for k in PRE_IDS:
        x = acc[k]
        if not x['races']:
            continue
        ds = sorted(x['days'])
        rows.append({'id': k, 'label': names[k], 'races': x['races'], 'pts': x['pts'], 'hitRate': x['hits'] / x['races'],
                     'roi': x['pay'] / (100 * x['pts']), 'ci': boot_ci([x['days'][d][0] for d in ds], [x['days'][d][1] for d in ds])})
        print('締切前 %-8s %-30s レース %5d 点 %.1f 的中 %.1f%% 回収 %.3f %s' % (
            k, names[k], x['races'], x['pts'] / x['races'], 100 * x['hits'] / x['races'], x['pay'] / (100 * x['pts']), rows[-1]['ci']))
    days = sorted({d for x in acc.values() for d in x['days']})
    return {'from': days[0] if days else None, 'to': days[-1] if days else None, 'rows': rows}


def run(a):
    sids = [s[0] for s in STRATEGIES]
    kinds = {s[0]: s[1] for s in STRATEGIES}
    S = len(sids)
    rec = [json.loads(line) for line in open(a.rec, encoding='utf-8')]
    dist = np.fromfile(a.dist, dtype=np.float32).reshape(-1, 120)
    if len(rec) != len(dist):
        sys.exit('記録 %d 行と --dist %d レースが合わない' % (len(rec), len(dist)))
    cells = {}  # (場, 月, 判定) → S × 4（買ったレース数・点数・的中レース数・払戻）
    sq = {}  # 同じキー → S × 3（レースの払戻²・点数²・払戻×点数。回収率の区間の目安）
    daily = {}  # 日 → S × 2（点数・払戻。全体の区間と月の推移）
    streak = np.zeros(S, int)
    worst = np.zeros(S, int)
    seen = skipped_odds = 0
    cur_d, res_by, odds_by = None, {}, {}
    for r, P in zip(rec, dist):
        if r['d'] < a.from_ or r['d'] > a.to or len(r['b']) != 6:
            continue
        if r['d'] != cur_d:
            cur_d = r['d']
            p = os.path.join(a.up, 'results', cur_d + '.json')
            rj = json.load(open(p, encoding='utf-8')) if os.path.exists(p) else {}
            res_by = {(x['race_stadium_number'], x['race_number']): x for x in rj.get('results') or []}
            odds_by = load_odds(a.odds, cur_d) or {}
        res = res_by.get((r['s'], r['r']))
        od = odds_by.get(r['s'] * 100 + r['r'])
        if res is None or not odds_ok(od) or not (P.sum() > 0.99):
            skipped_odds += 1
            continue
        P = P.astype(np.float64) / P.sum()
        win = winners(res)
        if not win['tri']:
            skipped_odds += 1
            continue
        seen += 1
        pk = picks(None, P, od)
        t = r.get('t') if r.get('t') in TYPES else 'middle'
        key = (r['s'], r['d'][:6], TYPES.index(t))
        c = cells.get(key)
        if c is None:
            c = cells[key] = np.zeros((S, 4), np.int64)
            sq[key] = np.zeros((S, 3), np.float64)
        dy = daily.setdefault(r['d'], np.zeros((S, 2), np.int64))
        for j, sid in enumerate(sids):
            ixs = pk.get(sid) or []
            w = win[kinds[sid]]
            if isinstance(ixs, tuple):  # 金額を割り振る買い方: 点数の代わりに 100 円の口数、払戻は口数倍
                ixs, units = ixs
                n = sum(units)
                pay = sum(w.get(i, 0) * u for i, u in zip(ixs, units))
            else:
                n = len(ixs)
                pay = sum(w.get(i, 0) for i in ixs)
            if n == 0:
                continue
            c[j, 0] += 1
            c[j, 1] += n
            c[j, 2] += 1 if pay > 0 else 0
            c[j, 3] += pay
            sq[key][j] += (pay * pay, n * n, pay * n)
            dy[j] += (n, pay)
            if pay > 0:
                streak[j] = 0
            else:
                streak[j] += 1
                worst[j] = max(worst[j], streak[j])
    days = sorted(daily)
    overall = []
    for j, sid in enumerate(sids):
        st = np.array([daily[d][j, 0] for d in days]) * 100
        py = np.array([daily[d][j, 1] for d in days])
        overall.append({'id': sid, 'roiCI': boot_ci(st, py), 'maxLose': int(worst[j])})
    stadiums = sorted({k[0] for k in cells})
    months = sorted({k[1] for k in cells})
    fixed = [s[0] for s in STRATEGIES if not s[0].split('_')[1].startswith('ev')]  # 1 レースの点数が決まっている買い方
    rows = []
    for k in sorted(cells):
        # 買い方ごとに [買ったレース, 点数, 的中レース, 払戻, 払戻² ÷ 1万]。点数が変わる買い方（期待値）は [.., 点数², 払戻×点数] も
        cs = []
        for j, sid in enumerate(sids):
            x = [int(v) for v in cells[k][j]] + [int(round(sq[k][j][0] / 1e4))]
            if sid not in fixed:
                x += [int(sq[k][j][1]), int(sq[k][j][2])]
            cs.append(x)
        rows.append([stadiums.index(k[0]), months.index(k[1]), k[2], cs])
    pre = None
    if a.preclose:
        pre = run_preclose(a, rec, dist)
        if pre['rows']:
            pre['note'] = ('アプリが締切前（最大 60 分前）に取ったオッズの控え（リポジトリの data/odds）で、オッズを使う買い方を選び直した結果です。'
                           '%s〜%s の %d レースだけなので、幅は広いです。2 連複・3 連複のオッズは控えに無いので入れていません。') % (
                               pre['from'], pre['to'], max(x['races'] for x in pre['rows']))
    out = {
        'version': 2,
        'generated': datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=9))).strftime('%Y-%m-%d %H:%M'),
        'from': days[0] if days else None, 'to': days[-1] if days else None, 'races': seen,
        'note': a.note or '',
        'stake': 100,
        'strategies': [dict({'id': s[0], 'kind': s[1], 'label': s[2], 'group': s[3], 'odds': s[4]},
                            **({'budget': ALLOC_BUDGET} if s[0].endswith('_a') else {})) for s in STRATEGIES],
        'types': TYPES, 'stadiums': stadiums, 'months': months,
        # rows: [場の番号, 月の番号, 判定の番号, 買い方ごとの [買ったレース, 点数, 的中レース, 払戻, 払戻²÷1万(, 点数², 払戻×点数)]]
        'rows': rows,
        'overall': overall,
        'preclose': pre,
    }
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    with open(a.out, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
    print('レース %d（オッズか結果が無くて外した %d）・マス %d → %s (%d KB)' % (seen, skipped_odds, len(rows), a.out, os.path.getsize(a.out) // 1024))
    tot = np.zeros((S, 4), np.int64)
    for c in cells.values():
        tot += c
    for j, sid in enumerate(sids):
        n, pts, hit, pay = tot[j]
        if n:
            print('%-8s %-34s 買ったレース %6d 点 %5.1f 的中 %5.1f%% 回収 %.3f %s 連敗 %d' % (
                sid, STRATEGIES[j][2], n, pts / n, 100 * hit / n, pay / (pts * 100), overall[j]['roiCI'], worst[j]))


def fetch_odds(a):
    s = datetime.datetime.strptime(a.from_, '%Y%m%d').date()
    e = datetime.datetime.strptime(a.to, '%Y%m%d').date()
    os.makedirs(a.out, exist_ok=True)

    def g(d, *ks):
        for k in ks:
            if not isinstance(d, dict):
                return np.nan
            d = d.get(str(k))
        try:
            return float(d)
        except (TypeError, ValueError):
            return np.nan

    for i in range((e - s).days + 1):
        d = (s + datetime.timedelta(i)).strftime('%Y%m%d')
        fn = os.path.join(a.out, d + '.npz')
        if os.path.exists(fn):
            continue
        try:
            req = urllib.request.Request(ODDS_URL.format(y=d[:4], d=d), headers={'User-Agent': UA})
            raw = urllib.request.urlopen(req, timeout=60).read()
        except Exception as ex:  # 無い日（中止の日など）は飛ばす
            print(d, 'なし', str(ex)[:60])
            continue
        js = json.loads(raw).get('odds', [])
        keys = []
        A = {k: [] for k in ('win', 'ex', 'q', 'tri', 'trio')}
        for r in js:
            keys.append(int(r['stadium_number']) * 100 + int(r['number']))
            A['win'].append([g(r.get('win_odds'), i) for i in range(1, 7)])
            A['ex'].append([g(r.get('exacta_odds'), x, y) for x, y in EX])
            A['q'].append([g(r.get('quinella_odds'), x, y) for x, y in QU])
            A['tri'].append([g(r.get('trifecta_odds'), x, y, z) for x, y, z in TRI])
            A['trio'].append([g(r.get('trio_odds'), x, y, z) for x, y, z in TRIO])
        np.savez_compressed(fn, keys=np.array(keys), **{k: np.array(v, np.float32).reshape(len(keys), -1) for k, v in A.items()})
        time.sleep(0.2)


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('cmd', choices=['run', 'fetch-odds'])
    ap.add_argument('--rec')
    ap.add_argument('--dist')
    ap.add_argument('--up')
    ap.add_argument('--odds')
    ap.add_argument('--out')
    ap.add_argument('--note')
    ap.add_argument('--preclose', help='締切前のオッズの控え（リポジトリの data/odds）')
    ap.add_argument('--from', dest='from_', default='20000101')
    ap.add_argument('--to', default='20991231')
    a = ap.parse_args(argv)
    if a.cmd == 'fetch-odds':
        fetch_odds(a)
    else:
        run(a)


if __name__ == '__main__':
    main()
