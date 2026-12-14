"""買い方の比べ（scripts/bet_compare.py）の買い目と払戻の読み方（2026-12-15）

numpy が無い所（GitHub Actions の検査）では飛ばす。手元で:
    python3 -m unittest scripts.tests.test_bet_compare -v
"""

from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

try:
    import numpy as np

    import bet_compare as bc  # noqa: E402
except ImportError:  # pragma: no cover
    np = None
    bc = None


def _race_probs(strength):
    """艇の強さ → 3 連単 120 組の確率（Plackett-Luce）。"""
    P = np.zeros(120)
    for i, (a, b, c) in enumerate(bc.TRI):
        s = list(strength)
        p = s[a - 1] / sum(s)
        r = sum(s) - s[a - 1]
        p *= s[b - 1] / r
        p *= s[c - 1] / (r - s[b - 1])
        P[i] = p
    return P


@unittest.skipUnless(np is not None, "numpy が無い")
class PicksTest(unittest.TestCase):
    def setUp(self):
        # 強い順に 3・1・5・2・6・4 号艇
        self.P = _race_probs([4.0, 2.0, 6.0, 1.0, 3.0, 1.5])
        self.odds = {
            "win": np.array([2.0, 5.0, 1.5, 30.0, 4.0, 10.0]),
            "ex": np.full(30, 20.0),
            "q": np.full(15, 10.0),
            "tri": np.full(120, 100.0),
            "trio": np.full(20, 30.0),
        }

    def test_counts_and_marks(self):
        o = bc.picks(0, self.P, self.odds)
        want = {"W_top": 1, "W_top2": 2, "X_p5": 5, "X_nag": 5, "X_box3": 6, "T_p10": 10, "T_f4": 4,
                "T_f6": 6, "T_nag": 20, "T_box3": 6, "T_box4": 24, "R_box4": 4, "T_fav10": 10, "T_mix10": 10}
        for k, n in want.items():
            self.assertEqual(len(o[k]), n, k)
            self.assertEqual(len(set(o[k])), n, k + " に同じ組が 2 回")
        self.assertEqual(o["W_top"], [2])  # ◎ = 3 号艇
        self.assertEqual(o["W_b1"], [0])
        self.assertEqual(o["W_fav"], [2])  # 1.5 倍 = 3 号艇
        self.assertEqual({bc.TRI[i][0] for i in o["T_nag"]}, {3})
        self.assertEqual({bc.TRI[i] for i in o["T_f4"]}, {(3, 1, 5), (3, 1, 2), (3, 5, 1), (3, 5, 2)})
        self.assertEqual(bc.TRI[o["T_p1"][0]], (3, 1, 5))

    def test_ev_uses_odds(self):
        o = bc.picks(0, self.P, self.odds)
        win = self.P @ bc.M_WIN
        self.assertEqual(o["W_ev12"], [i for i in range(6) if win[i] * self.odds["win"][i] >= 1.2])
        self.assertEqual(o["T_ev10"], [i for i in range(120) if self.P[i] * 100 >= 1.0])
        # オッズが無い組は買わない
        self.odds["tri"][:] = np.nan
        self.assertEqual(bc.picks(0, self.P, self.odds)["T_ev10"], [])

    def test_allocate(self):
        # 1 組に最低 1 口、残りを確率に比例（端数は小数部の大きい順）。足りない時は確率の高い順に 1 口ずつ
        self.assertEqual(bc.allocate([0.5, 0.3, 0.2], 10), [5, 3, 2])
        self.assertEqual(bc.allocate([0.1, 0.5, 0.4], 2), [0, 1, 1])
        self.assertEqual(bc.allocate([0.3, 0.3], 0), [0, 0])
        o = bc.picks(0, self.P, self.odds)
        for b in bc.ALLOC_IDS:
            ixs, units = o[b + "_a"]
            self.assertEqual(ixs, o[b], b)
            self.assertEqual(sum(units), bc.ALLOC_BUDGET // 100, b)
            self.assertTrue(all(u >= 1 for u in units), b)
            self.assertLess(len(ixs), bc.ALLOC_BUDGET // 100, b + " は 10 点未満の買い方だけ")

    def test_derived_probs_sum_to_one(self):
        for M in (bc.M_WIN, bc.M_EX, bc.M_QU, bc.M_TRIO):
            self.assertAlmostEqual(float((self.P @ M).sum()), 1.0, places=9)


@unittest.skipUnless(np is not None, "numpy が無い")
class WinnersTest(unittest.TestCase):
    def test_parse_with_dead_heat(self):
        res = {"payouts": {
            "win": [{"combination": "1", "payout": 150}],
            "exacta": [{"combination": "1-2", "payout": 500}, {"combination": "1-3", "payout": 700}],
            "quinella": [{"combination": "2=1", "payout": 300}],
            "trifecta": [{"combination": "1-2-3", "payout": 1200}],
            "trio": [{"combination": "3=1=2", "payout": 400}],
        }}
        w = bc.winners(res)
        self.assertEqual(w["win"], {0: 150})
        self.assertEqual(w["ex"], {bc.EX_IX[(1, 2)]: 500, bc.EX_IX[(1, 3)]: 700})
        self.assertEqual(w["qu"], {bc.QU_IX[(1, 2)]: 300})
        self.assertEqual(w["tri"], {bc.TRI_IX[(1, 2, 3)]: 1200})
        self.assertEqual(w["trio"], {bc.TRIO_IX[(1, 2, 3)]: 400})

    def test_missing_or_broken(self):
        w = bc.winners({"payouts": {"trifecta": [{"combination": "x-y-z", "payout": 1}], "win": None}})
        self.assertEqual(w, {"win": {}, "ex": {}, "qu": {}, "tri": {}, "trio": {}})


if __name__ == "__main__":
    unittest.main()
