#!/usr/bin/env node
/**
 * 裏ページで選んだ買い方を、レース詳細に出す（src/reporting/lab_picks.js、2026-12-15）。
 *   - 買い方の一覧が scripts/bet_compare.py の STRATEGIES・ALLOC_IDS と同じ
 *   - 組の選び方が bet_compare.py の picks() と同じ（python3 + numpy がある時。無ければその分だけ飛ばす）
 *   - 金額の割り振り（labAllocate）が bet_compare.py の allocate() と同じで、100 円単位・合計が予算どおり
 *   - 予算を買い方で分ける・足りない時・オッズが無い時の表示
 *   - 裏ページの保存の形（assets/lab.js の labPicksValue）と、ビルドへの組み込み
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'src', 'reporting', 'lab_picks.js'), 'utf8');
const PY = fs.readFileSync(path.join(ROOT, 'scripts', 'bet_compare.py'), 'utf8');

let pass = 0,
  fail = 0;
function t(name, fn) {
  try {
    fn();
    pass++;
    console.log('  ✓ ' + name);
  } catch (e) {
    fail++;
    console.log('  ✗ ' + name + '\n    ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n    ') : e));
  }
}

const plain = (x) => JSON.parse(JSON.stringify(x)); // vm の中の配列を、外の配列にする（deepStrictEqual 用）
function load(store) {
  const ls = {
    _m: Object.assign({}, store || {}),
    getItem(k) {
      return Object.prototype.hasOwnProperty.call(this._m, k) ? this._m[k] : null;
    },
    setItem(k, v) {
      this._m[k] = String(v);
    },
  };
  const ctx = { console, localStorage: ls, Math, JSON, isFinite, isNaN, String, Number, Object, Array };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(
    SRC + '\n;globalThis.LAB_STRATEGIES = LAB_STRATEGIES; globalThis.LAB_ALLOC_IDS = LAB_ALLOC_IDS;',
    ctx
  );
  return ctx;
}

// 決まった乱数（テストを毎回同じにする）
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
function randomRace(seed) {
  const r = rng(seed);
  const w = [1, 2, 3, 4, 5, 6].map((b) => Math.pow(r() + 0.05, 2) * (b === 1 ? 3 : 1));
  const dist = {};
  let tot = 0;
  for (let a = 1; a <= 6; a++)
    for (let b = 1; b <= 6; b++)
      for (let c = 1; c <= 6; c++) {
        if (a === b || b === c || a === c) continue;
        const v = w[a - 1] * w[b - 1] * w[c - 1] * (0.5 + r());
        dist[a + '-' + b + '-' + c] = v;
        tot += v;
      }
  Object.keys(dist).forEach((k) => (dist[k] /= tot));
  const odds = { win: {}, exacta: {}, quinella: {}, trifecta: {}, trio: {} };
  const o = (p) => Math.round(Math.max(1.0, (0.75 / Math.max(p, 1e-4)) * (0.6 + 0.8 * r())) * 10) / 10;
  const win = [0, 0, 0, 0, 0, 0],
    ex = {},
    qu = {},
    trio = {};
  Object.keys(dist).forEach((k) => {
    const [a, b, c] = k.split('-').map(Number);
    win[a - 1] += dist[k];
    ex[a + '-' + b] = (ex[a + '-' + b] || 0) + dist[k];
    const q = Math.min(a, b) + '-' + Math.max(a, b);
    qu[q] = (qu[q] || 0) + dist[k];
    const tr = [a, b, c].sort().join('-');
    trio[tr] = (trio[tr] || 0) + dist[k];
    odds.trifecta[k] = o(dist[k]);
  });
  win.forEach((p, i) => (odds.win[String(i + 1)] = o(p)));
  Object.keys(ex).forEach((k) => (odds.exacta[k] = o(ex[k])));
  Object.keys(qu).forEach((k) => (odds.quinella[k] = o(qu[k])));
  Object.keys(trio).forEach((k) => (odds.trio[k] = o(trio[k])));
  return { dist, odds };
}

console.log('test_lab_picks.js');

t('買い方の一覧が bet_compare.py の STRATEGIES・ALLOC_IDS と同じ', () => {
  const ctx = load();
  const py = [...PY.matchAll(/^\s+\('([A-Z]_[a-z0-9]+)', '(\w+)', '([^']+)', '[^']+', (True|False)\),$/gm)].map((m) => [
    m[1],
    m[2],
    m[3],
    m[4] === 'True',
  ]);
  assert.ok(py.length >= 36, 'STRATEGIES を読めない: ' + py.length);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.LAB_STRATEGIES)), py);
  const alloc = /^ALLOC_IDS = \[([^\]]+)\]/m.exec(PY);
  assert.ok(alloc, 'ALLOC_IDS');
  assert.deepStrictEqual(
    Array.from(ctx.LAB_ALLOC_IDS),
    alloc[1].split(',').map((x) => x.trim().replace(/'/g, ''))
  );
  assert.ok(/^ALLOC_BUDGET = 1000$/m.test(PY) && /LAB_ALLOC_BUDGET = 1000;/.test(SRC), '1000 円');
});

t('割り振り: 最低 100 円 + 残りを確率に比例、合計は口数どおり', () => {
  const ctx = load();
  assert.deepStrictEqual(Array.from(ctx.labAllocate([0.5, 0.3, 0.2], 10)), [5, 3, 2]);
  assert.deepStrictEqual(Array.from(ctx.labAllocate([0.1, 0.5, 0.4], 2)), [0, 1, 1]); // 足りない = 確率の高い順に 1 口
  assert.deepStrictEqual(Array.from(ctx.labAllocate([0.2, 0.2, 0.2], 3)), [1, 1, 1]);
  assert.deepStrictEqual(Array.from(ctx.labAllocate([0.3, 0.3], 0)), [0, 0]);
  const r = rng(7);
  for (let k = 0; k < 200; k++) {
    const n = 1 + Math.floor(r() * 24);
    const p = Array.from({ length: n }, () => r());
    const u = Math.floor(r() * 60);
    const a = Array.from(ctx.labAllocate(p, u));
    assert.strictEqual(
      a.reduce((x, y) => x + y, 0),
      Math.min(u, Math.max(u, 0)),
      'sum ' + JSON.stringify([p.length, u])
    );
    if (u >= n)
      assert.ok(
        a.every((x) => x >= 1),
        '最低 1 口'
      );
  }
});

t('予算を買い方で分ける・足りない時・オッズが無い時', () => {
  const ctx = load();
  const { dist } = randomRace(3);
  const picks = ctx.labPicks(dist, null);
  // 1000 円を 2 通りで: 500 円ずつ。2連単 5 点 = 100 円ずつ、3連単 10 点は 5 点だけ（足りない）
  const plan = ctx.labPlan(['X_p5', 'T_p10', 'T_ev12'], picks, 1000);
  assert.strictEqual(plan.total, 1000);
  const [x, tt, ev] = plan.rows;
  assert.deepStrictEqual(plain(x.tickets.map((q) => q.yen)), [100, 100, 100, 100, 100]);
  assert.strictEqual(tt.tickets.length, 5);
  assert.ok(/予算が足りない/.test(tt.note), tt.note);
  assert.strictEqual(ev.tickets.length, 0);
  assert.ok(/オッズが無い/.test(ev.note), ev.note);
  // 予算なし: 1 点 100 円、「1000円を確率に比例」は 1000 円
  const p2 = ctx.labPlan(['T_p5', 'T_p5_a'], picks, 0);
  assert.deepStrictEqual(plain(p2.rows[0].tickets.map((q) => q.yen)), [100, 100, 100, 100, 100]);
  assert.strictEqual(
    p2.rows[1].tickets.reduce((a, q) => a + q.yen, 0),
    1000
  );
  assert.ok(p2.rows[1].tickets[0].yen >= p2.rows[1].tickets[4].yen, '確率の高い組ほど多い');
  // 割り切れない予算: 先の買い方から 100 円ずつ
  const p3 = ctx.labPlan(['W_top', 'X_p1', 'T_p1'], picks, 1050);
  assert.deepStrictEqual(plain(p3.rows.map((r) => r.tickets[0].yen)), [400, 300, 300]);
});

t('保存した選びを読む（壊れた値・知らない id は捨てる）', () => {
  const ok = load({
    boatrace_lab_picks: JSON.stringify({ ids: ['T_p10', 'NOPE', 'X_p5_a', 'W_top_a'], budget: 1234 }),
  });
  const v = ok.labLoadPicks();
  assert.deepStrictEqual(Array.from(v.ids), ['T_p10', 'X_p5_a']);
  assert.strictEqual(v.budget, 1200);
  assert.strictEqual(load({ boatrace_lab_picks: '{bad' }).labLoadPicks(), null);
  assert.strictEqual(load({ boatrace_lab_picks: JSON.stringify({ ids: [] }) }).labLoadPicks(), null);
  assert.strictEqual(load().labLoadPicks(), null);
});

t('レース詳細の欄: 選んだ買い方と金額が出る・選んでいなければ空', () => {
  const { dist } = randomRace(5);
  const ctx = load({ boatrace_lab_picks: JSON.stringify({ ids: ['T_p5', 'W_top'], budget: 1000 }) });
  ctx.buildTrifectaProbDist = () => dist;
  ctx.escText = (s) => String(s).replace(/</g, '&lt;');
  const html = ctx._renderLabPicks({ marks: [{ boat: 1, prob: 0.5 }] }, null);
  assert.ok(/裏ページで選んだ買い方/.test(html), html.slice(0, 200));
  assert.ok(/予算 ¥1,000 を割り振り/.test(html));
  assert.ok(/3連単 確率順 5点/.test(html) && /単勝 ◎ 1点/.test(html));
  assert.ok(/号艇/.test(html), '単勝は号艇で出す');
  assert.ok(/合計 ¥1,000/.test(html));
  const none = load();
  none.buildTrifectaProbDist = () => dist;
  assert.strictEqual(none._renderLabPicks({ marks: [{ boat: 1, prob: 0.5 }] }, null), '');
});

t('オッズは 10 分以内のものだけ使う', () => {
  const { dist, odds } = randomRace(9);
  const ctx = load({ boatrace_lab_picks: JSON.stringify({ ids: ['T_fav10'] }) });
  ctx.buildTrifectaProbDist = () => dist;
  ctx.escText = (s) => String(s);
  ctx.ODDS_STALE_EV_MIN = 10;
  ctx._raceOddsAgeMin = () => 3;
  assert.ok(!/オッズが無い/.test(ctx._renderLabPicks({ marks: [{}] }, odds)), '新しいオッズなら出す');
  ctx._raceOddsAgeMin = () => 25;
  assert.ok(/オッズが無い（または古い）/.test(ctx._renderLabPicks({ marks: [{}] }, odds)), '古いオッズでは出さない');
});

// bet_compare.py の picks() と突き合わせる（python3 + numpy がある時だけ）
const probe = spawnSync('python3', ['-c', 'import numpy'], { encoding: 'utf8' });
if (probe.status !== 0) {
  console.log('  - picks() との突き合わせ: python3 か numpy が無いので飛ばす');
} else {
  t('組の選び方が bet_compare.py の picks() と同じ（ランダムな 30 レース）', () => {
    const races = Array.from({ length: 30 }, (_, i) => randomRace(100 + i));
    const ctx = load();
    const js = races.map(({ dist, odds }) => {
      const p = ctx.labPicks(dist, odds);
      const o = {};
      Object.keys(p).forEach((k) => (o[k] = p[k].tickets.map((x) => x.combo)));
      return plain(o);
    });
    const code = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'scripts'))})
import numpy as np
import bet_compare as bc
races = json.load(sys.stdin)
out = []
for r in races:
    d, o = r['dist'], r['odds']
    P = np.array([d['%d-%d-%d' % t] for t in bc.TRI])
    od = {'win': np.array([o['win'][str(i)] for i in range(1, 7)]),
          'ex': np.array([o['exacta']['%d-%d' % t] for t in bc.EX]),
          'q': np.array([o['quinella']['%d-%d' % t] for t in bc.QU]),
          'tri': np.array([o['trifecta']['%d-%d-%d' % t] for t in bc.TRI]),
          'trio': np.array([o['trio']['%d-%d-%d' % t] for t in bc.TRIO])}
    pk = bc.picks(None, P / P.sum(), od)
    names = {'win': [str(i) for i in range(1, 7)], 'ex': ['%d-%d' % t for t in bc.EX], 'qu': ['%d=%d' % t for t in bc.QU],
             'tri': ['%d-%d-%d' % t for t in bc.TRI], 'trio': ['%d=%d=%d' % t for t in bc.TRIO]}
    kinds = {s[0]: s[1] for s in bc.STRATEGIES}
    res = {}
    for k, v in pk.items():
        if isinstance(v, tuple):
            res[k] = [[names[kinds[k]][i] for i in v[0]], list(v[1])]
        else:
            res[k] = [names[kinds[k]][i] for i in v]
    out.append(res)
print(json.dumps(out))
`;
    const r = spawnSync('python3', ['-I', '-c', code], { input: JSON.stringify(races), encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    const py = JSON.parse(r.stdout);
    let n = 0;
    py.forEach((p, i) => {
      Object.keys(p).forEach((k) => {
        if (k.endsWith('_a')) {
          // 割り振り: 元の組と口数が、アプリの labPlan（予算なし = 1000 円）と同じ
          const plan = ctx.labPlan([k], ctx.labPicks(races[i].dist, races[i].odds), 0).rows[0];
          const units = [];
          p[k][0].forEach((c) => {
            const hit = plan.tickets.find((q) => q.combo === c);
            units.push(hit ? hit.yen / 100 : 0);
          });
          assert.deepStrictEqual(units, p[k][1], 'race ' + i + ' ' + k);
        } else {
          assert.deepStrictEqual(js[i][k], p[k], 'race ' + i + ' ' + k);
        }
        n++;
      });
    });
    assert.ok(n >= 30 * 45, 'compared ' + n);
  });
}

t('裏ページの保存の形（assets/lab.js の labPicksValue）', () => {
  const lab = require(path.join(ROOT, 'assets', 'lab.js'));
  const v = lab.labPicksValue(['T_p10', 'X', 'T_p10', 'W_top'], '1,250円', ['T_p10', 'W_top']);
  assert.deepStrictEqual(v.ids, ['T_p10', 'W_top']);
  assert.strictEqual(v.budget, 1200);
  assert.strictEqual(lab.labPicksValue(['W_top'], '', ['W_top']).budget, 0);
  assert.strictEqual(lab.labPicksValue(['W_top'], '50', ['W_top']).budget, 0);
  const html = fs.readFileSync(path.join(ROOT, 'lab.html'), 'utf8');
  ['pkBudget', 'pkSave', 'pkClear', 'pkCount', 'pkSaved'].forEach((id) =>
    assert.ok(html.includes('id="' + id + '"'), id)
  );
  const js = fs.readFileSync(path.join(ROOT, 'assets', 'lab.js'), 'utf8');
  assert.ok(js.includes("'boatrace_lab_picks'") && SRC.includes("'boatrace_lab_picks'"), '同じキー');
});

t('ビルドに組み込まれている（app-rest。予想を残す時にも使う）', () => {
  const bets = fs.readFileSync(path.join(ROOT, 'src', 'reporting', 'race_detail_bets.js'), 'utf8');
  assert.ok(/_renderLabPicks\(activePred \|\| progPred, raceOdds\)/.test(bets), 'race_detail_bets.js から呼ぶ');
  const b = fs.readFileSync(path.join(ROOT, 'build', 'build.mjs'), 'utf8');
  assert.ok(/marker: 'REPORTING_LAB_PICKS', src: 'reporting\/lab_picks\.js'/.test(b), 'build.mjs');
  const sp = fs.readFileSync(path.join(ROOT, 'scripts', 'split_app.py'), 'utf8');
  assert.strictEqual(
    (sp.match(/'REPORTING_LAB_PICKS'/g) || []).length,
    1,
    'split_app.py (rest only。detail chunk ではない)'
  );
  const app = fs.readFileSync(path.join(ROOT, 'assets', 'app.js'), 'utf8');
  assert.ok(
    app.includes('/* BUILD:REPORTING_LAB_PICKS:START */') && app.includes('function _renderLabPicks('),
    'app.js'
  );
  const rest = fs.readFileSync(path.join(ROOT, 'assets', 'app-rest.js'), 'utf8');
  assert.ok(rest.includes('function _renderLabPicks(') && rest.includes('function _labBetsFor('), 'app-rest.js');
  const det = fs.readFileSync(path.join(ROOT, 'assets', 'app-rest-detail.js'), 'utf8');
  assert.ok(!det.includes('function _renderLabPicks('), 'app-rest-detail.js には置かない（二重定義しない）');
});

t('組の書き方を払戻の形にそろえる（_labNormCombo）', () => {
  const ctx = load();
  assert.strictEqual(ctx._labNormCombo('win', '3'), '3');
  assert.strictEqual(ctx._labNormCombo('ex', '2-1'), '2-1');
  assert.strictEqual(ctx._labNormCombo('qu', '3=1'), '1=3');
  assert.strictEqual(ctx._labNormCombo('tri', '3-1-2'), '3-1-2');
  assert.strictEqual(ctx._labNormCombo('trio', '3=1=2'), '1=2=3');
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
