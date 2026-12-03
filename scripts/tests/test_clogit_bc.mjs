/**
 * scripts/clogit_bc.mjs（条件付きロジットを、コースごとの重みで当てはめる。2026-12-01）
 *
 *   - L-BFGS: 2 次の式の最小・凸でない谷（Rosenbrock）
 *   - 当てはめ: 手で解ける例 / 作ったデータから元の重み・定数項・表が戻る / 項目の大きさを変えても同じ予想
 *   - そのコースで動かない項目・まれな印の重みは 0
 *   - 返す重みは、そろえる前の項目にそのまま掛ける形（アプリの式 = 重み × 特徴量の和 と同じ）
 *   - レースごとの重み (data.w。2026-12-03): 重み 2 = 同じレースを 2 回 / 重み 0 = 入れない / そろって何倍にしても同じ
 *
 *   node scripts/tests/test_clogit_bc.mjs
 */
import assert from 'node:assert';
import { lbfgs, fitByCourse, RARE_FRAC } from '../clogit_bc.mjs';

let pass = 0,
  fail = 0;
function t(name, fn) {
  try {
    fn();
    console.log('  PASS:', name);
    pass++;
  } catch (e) {
    console.log('  FAIL:', name, '\n    ', e && e.message);
    fail++;
  }
}
const near = (a, b, msg, eps) => assert.ok(Math.abs(a - b) < (eps || 1e-9), (msg || '') + ' got ' + a + ' / want ' + b);
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
const softmax = (u) => {
  const m = Math.max(...u);
  const e = u.map((v) => Math.exp(v - m));
  const s = e.reduce((a, b) => a + b, 0);
  return e.map((v) => v / s);
};

console.log('[L-BFGS]');
t('2 次の式: 最小の点に着く（解析解と同じ）', () => {
  // f(x) = ½ xᵀAx − bᵀx。A = [[3, 1], [1, 2]]、b = [1, 1] → x = A⁻¹b = [0.2, 0.4]
  const f = (x) => ({
    loss: 0.5 * (3 * x[0] * x[0] + 2 * x[0] * x[1] + 2 * x[1] * x[1]) - x[0] - x[1],
    grad: Float64Array.from([3 * x[0] + x[1] - 1, x[0] + 2 * x[1] - 1]),
  });
  const r = lbfgs(f, [5, -7]);
  near(r.x[0], 0.2, 'x0', 1e-6);
  near(r.x[1], 0.4, 'x1', 1e-6);
  near(r.loss, -0.3, '最小の値', 1e-10);
  assert.ok(r.converged);
  assert.ok(r.iters < 30, '反復 ' + r.iters);
});
t('曲がった谷（Rosenbrock）でも最小 (1, 1) に着く', () => {
  const f = (x) => {
    const a = 1 - x[0],
      b = x[1] - x[0] * x[0];
    return { loss: a * a + 100 * b * b, grad: Float64Array.from([-2 * a - 400 * x[0] * b, 200 * b]) };
  };
  const r = lbfgs(f, [-1.2, 1], { maxIter: 2000, tol: 1e-9 });
  near(r.x[0], 1, 'x0', 1e-4);
  near(r.x[1], 1, 'x1', 1e-4);
});
t('始めから最小の点なら、動かない / 反復の上限で止まる', () => {
  const f = (x) => ({ loss: x[0] * x[0], grad: Float64Array.from([2 * x[0]]) });
  const r0 = lbfgs(f, [0]);
  assert.strictEqual(r0.iters, 0);
  assert.strictEqual(r0.x[0], 0);
  const g = (x) => ({ loss: Math.pow(x[0] - 3, 4), grad: Float64Array.from([4 * Math.pow(x[0] - 3, 3)]) });
  assert.ok(lbfgs(g, [0], { maxIter: 3 }).iters <= 3);
});

// ---------- 当てはめ ----------
// 作ったデータ: n レース × A 艇。コース c の艇の効用 = off + b[c] + W[c]・x（+ 表）。当たりは、その確率で引く
function synth({ n, seed, W, bias, A = 6, off = null, tabs = null, extra = null }) {
  const r = rng(seed);
  const K = W[0].length + (extra ? extra.length : 0);
  const K0 = W[0].length;
  const X = new Float32Array(n * A * K),
    c = new Uint8Array(n * A),
    y = new Int32Array(n);
  const offs = off ? new Float32Array(n * A) : null;
  const tcols = tabs ? [new Int32Array(n * A)] : [];
  for (let i = 0; i < n; i++) {
    const order = [0, 1, 2, 3, 4, 5].sort(() => r() - 0.5).slice(0, A); // コースは毎レース入れ替える
    const prev = Math.floor(r() * 6);
    const u = [];
    for (let a = 0; a < A; a++) {
      const row = i * A + a,
        cc = order[a];
      c[row] = cc;
      let s = bias[cc];
      for (let k = 0; k < K0; k++) {
        const v = r() * 2 - 1;
        X[row * K + k] = v;
        s += W[cc][k] * v;
      }
      if (extra) extra.forEach((fn, j) => (X[row * K + K0 + j] = fn(r, cc, row)));
      if (offs) {
        offs[row] = off[cc];
        s += off[cc];
      }
      if (tabs) {
        tcols[0][row] = prev * 6 + cc;
        s += tabs[prev * 6 + cc];
      }
      u.push(s);
    }
    const p = softmax(u);
    let q = r(),
      win = A - 1;
    for (let a = 0; a < A; a++) {
      q -= p[a];
      if (q <= 0) {
        win = a;
        break;
      }
    }
    y[i] = win;
  }
  return { n, A, K, X, c, y, off: offs, tabs: tcols, tabSize: 36 };
}
// 当てはめた重みでの確率（アプリの式: off + bias[c] + W[c]・x + 表）
function probs(fit, d, i) {
  const u = [];
  for (let a = 0; a < d.A; a++) {
    const row = i * d.A + a,
      cc = d.c[row];
    let s = fit.bias[cc] + (d.off ? d.off[row] : 0);
    for (let k = 0; k < d.K; k++) s += fit.W[cc][k] * d.X[row * d.K + k];
    d.tabs.forEach((t, j) => (s += fit.T[j][t[row]]));
    u.push(s);
  }
  return softmax(u);
}
const logLoss = (fit, d) => {
  let s = 0;
  for (let i = 0; i < d.n; i++) s -= Math.log(probs(fit, d, i)[d.y[i]]);
  return s / d.n;
};

console.log('[当てはめ: 手で解ける例]');
t('2 艇・項目 1 つ（+1 / −1）: w = ½ ln(k / (n − k))（正則化なし）', () => {
  // 1 コースの艇が x = +1、2 コースの艇が x = −1。1 コースが n 回中 k 回勝つ。コースごとの重みなので、
  //   項目は「そのコースでは動かない」→ 重みは 0 で、差は定数項に出る: b[0] − b[1] = ln(k / (n − k))
  const n = 200,
    k = 140;
  const X = new Float32Array(n * 2),
    c = new Uint8Array(n * 2),
    y = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    X[i * 2] = 1;
    X[i * 2 + 1] = -1;
    c[i * 2] = 0;
    c[i * 2 + 1] = 1;
    y[i] = i < k ? 0 : 1;
  }
  const fit = fitByCourse({ n, A: 2, K: 1, X, c, y }, { l2: 0, rareFrac: 0 });
  assert.strictEqual(fit.W[0][0], 0, 'そのコースで動かない項目');
  assert.strictEqual(fit.W[1][0], 0);
  near(fit.bias[0] - fit.bias[1], Math.log(k / (n - k)), '定数項の差', 1e-5);
  near(fit.loss, -((k / n) * Math.log(k / n) + (1 - k / n) * Math.log(1 - k / n)), '損失', 1e-9);
});
t('オフセットで説明が付く分は、定数項に乗らない', () => {
  const n = 200,
    k = 140;
  const X = new Float32Array(n * 2),
    c = new Uint8Array(n * 2),
    y = new Int32Array(n),
    off = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    c[i * 2] = 0;
    c[i * 2 + 1] = 1;
    off[i * 2] = Math.log(0.7 / 0.3);
    y[i] = i < k ? 0 : 1;
  }
  const fit = fitByCourse({ n, A: 2, K: 1, X, c, y, off }, { l2: 0 });
  near(fit.bias[0] - fit.bias[1], 0, '定数項の差', 1e-5);
});

console.log('[当てはめ: 作ったデータから元の値が戻る]');
const TRUE_W = [
  [1.2, -0.7, 0.4],
  [0.3, 0.9, 0],
  [-0.5, 0.2, 0.8],
  [0.9, 0, -0.3],
  [0, -1.1, 0.5],
  [0.6, 0.6, 0.6],
];
const TRUE_B = [0.8, 0.2, 0, -0.1, -0.5, -1.2];
const SYN = synth({ n: 30000, seed: 20261201, W: TRUE_W, bias: TRUE_B });
const FIT = fitByCourse(SYN, { l2: 1e-6 });
t('コースごとの重み（6 × 3）が戻る（±0.15。勝つことの少ないコースほど誤差が大きい）。定数項は差だけが決まる', () => {
  for (let cc = 0; cc < 6; cc++) for (let k = 0; k < 3; k++) near(FIT.W[cc][k], TRUE_W[cc][k], 'コース ' + (cc + 1) + ' 項目 ' + k, 0.15);
  for (let cc = 1; cc < 6; cc++) near(FIT.bias[cc] - FIT.bias[0], TRUE_B[cc] - TRUE_B[0], '定数項 ' + (cc + 1), 0.15);
  // コースごとに別の重みになっている（1 コースの 1.2 と 3 コースの −0.5 を取り違えない）
  assert.ok(FIT.W[0][0] > 0.9 && FIT.W[2][0] < -0.3 && FIT.W[4][1] < -0.8 && Math.abs(FIT.W[3][1]) < 0.2);
  assert.ok(FIT.converged, '収束');
  assert.deepStrictEqual(FIT.rare, []);
  assert.deepStrictEqual(FIT.T, []);
});
t('損失: 返す値は正則化なしの平均。元の重みの損失より悪くない / 重みなしよりずっと良い', () => {
  near(FIT.loss, logLoss(FIT, SYN), '返す損失 = 自分で計算した損失', 1e-9);
  const truth = logLoss({ W: TRUE_W, bias: TRUE_B, T: [] }, SYN);
  const none = logLoss({ W: TRUE_W.map((w) => w.map(() => 0)), bias: [0, 0, 0, 0, 0, 0], T: [] }, SYN);
  assert.ok(FIT.loss <= truth + 1e-6, FIT.loss + ' / ' + truth);
  assert.ok(FIT.loss < none - 0.2, FIT.loss + ' / ' + none);
});
t('別の種で作ったデータでも、当てはめた重みは良い（覚え込みでない）', () => {
  const other = synth({ n: 8000, seed: 7, W: TRUE_W, bias: TRUE_B });
  const truth = logLoss({ W: TRUE_W, bias: TRUE_B, T: [] }, other);
  assert.ok(logLoss(FIT, other) < truth + 0.003, logLoss(FIT, other) + ' / ' + truth);
});
t('オフセットと表（前の着のコース × 自分のコース）つき: 表は「自分のコースごとの定数」を除いて戻る', () => {
  const r = rng(5);
  const T = Array.from({ length: 36 }, () => r() * 1.2 - 0.6);
  const off = [0.5, 0.2, 0, -0.2, -0.6, -1];
  const d = synth({ n: 40000, seed: 11, W: TRUE_W, bias: [0, 0, 0, 0, 0, 0], A: 5, off, tabs: T });
  const fit = fitByCourse(d, { l2: 1e-6 });
  assert.strictEqual(fit.T.length, 1);
  assert.strictEqual(fit.T[0].length, 36);
  // 表の列（自分のコース）ごとに全行へ同じ数を足しても、定数項と入れ替えが利く → 列の平均を引いて比べる
  const center = (tab) => {
    const out = tab.slice();
    for (let cc = 0; cc < 6; cc++) {
      let m = 0;
      for (let p = 0; p < 6; p++) m += tab[p * 6 + cc] / 6;
      for (let p = 0; p < 6; p++) out[p * 6 + cc] -= m;
    }
    return out;
  };
  const a = center(fit.T[0]),
    b = center(T);
  a.forEach((v, i) => near(v, b[i], '表 ' + i, 0.25));
  // 元の表と強く相関する（当てずっぽうなら 0 に近い）
  const dot = (x, y) => x.reduce((q, v, i) => q + v * y[i], 0);
  assert.ok(dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b)) > 0.9, '表の相関 ' + dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b)));
  for (let cc = 0; cc < 6; cc++) for (let k = 0; k < 3; k++) near(fit.W[cc][k], TRUE_W[cc][k], 'コース ' + (cc + 1) + ' 項目 ' + k, 0.15);
  near(fit.loss, logLoss(fit, d), '損失', 1e-9);
});

console.log('[項目の大きさ・平均に依らない]');
t('項目を 100 倍して 5 を足しても、予想は同じ（重みは 1/100・定数項が吸う）', () => {
  const d2 = Object.assign({}, SYN, { X: Float32Array.from(SYN.X) });
  for (let row = 0; row < SYN.n * SYN.A; row++) d2.X[row * 3 + 1] = SYN.X[row * 3 + 1] * 100 + 5;
  const f2 = fitByCourse(d2, { l2: 1e-6 });
  for (let cc = 0; cc < 6; cc++) {
    near(f2.W[cc][1] * 100, FIT.W[cc][1], 'コース ' + (cc + 1), 2e-3);
    near(f2.W[cc][0], FIT.W[cc][0], 'ほかの項目', 2e-3);
  }
  for (const i of [0, 17, 999]) probs(f2, d2, i).forEach((p, a) => near(p, probs(FIT, SYN, i)[a], '確率 ' + i, 1e-3));
});
t('平均が大きい項目（50 を足す）でも、予想は同じ（平均の分は定数項が吸う）', () => {
  // 項目をコースごとにそろえて（平均を引いて）から当てはめる。そろえ方と勾配が食い違うと、平均の大きい項目で外れる
  const d3 = Object.assign({}, SYN, { X: Float32Array.from(SYN.X) });
  for (let row = 0; row < SYN.n * SYN.A; row++) d3.X[row * 3 + 2] = SYN.X[row * 3 + 2] + 50;
  const f3 = fitByCourse(d3, { l2: 1e-6 });
  assert.ok(f3.converged, '収束していない（' + f3.iters + ' 回）');
  for (let cc = 0; cc < 6; cc++) for (let k = 0; k < 3; k++) near(f3.W[cc][k], FIT.W[cc][k], 'コース ' + (cc + 1) + ' の項目 ' + k, 2e-3);
  near(f3.loss, FIT.loss, '損失', 1e-5);
  for (const i of [0, 17, 999]) probs(f3, d3, i).forEach((p, a) => near(p, probs(FIT, SYN, i)[a], '確率 ' + i, 1e-3));
  // 定数項は、平均 × 重みの分だけずれる
  for (let cc = 0; cc < 5; cc++) near((f3.bias[cc] - f3.bias[5]) - (FIT.bias[cc] - FIT.bias[5]), -50 * (f3.W[cc][2] - f3.W[5][2]), '定数項 ' + cc, 0.02);
});
t('正則化つきの最小の条件を満たす（手で解ける例: 2(σ(2w) − k/n) + λw = 0）', () => {
  // 2 艇とも同じコース・項目 1 つ（+1 / −1）。そのコースでの平均は 0・ばらつきは 1 なので、そろえた後の重み = w。
  //   目的 = −[k ln σ(2w) + (n − k) ln σ(−2w)] / n + ½ λ w²
  const n = 200,
    k = 150;
  const X = new Float32Array(n * 2),
    c = new Uint8Array(n * 2),
    y = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    X[i * 2] = 1;
    X[i * 2 + 1] = -1;
    y[i] = i < k ? 0 : 1;
  }
  const sig = (z) => 1 / (1 + Math.exp(-z));
  let prev = Infinity;
  for (const l2 of [0, 0.05, 0.5, 2]) {
    const fit = fitByCourse({ n, A: 2, K: 1, X, c, y }, { l2, rareFrac: 0 });
    const w = fit.W[0][0];
    near(2 * (sig(2 * w) - k / n) + l2 * w, 0, 'λ = ' + l2 + ' の最小の条件（w = ' + w + '）', 1e-6);
    assert.ok(w > 0 && w < prev, 'λ が大きいほど小さい: ' + w);
    prev = w;
    // 返す損失は、正則化を足す前の平均
    near(fit.loss, -((k / n) * Math.log(sig(2 * w)) + (1 - k / n) * Math.log(sig(-2 * w))), '損失 λ = ' + l2, 1e-9);
  }
  near(fitByCourse({ n, A: 2, K: 1, X, c, y }, { l2: 0, rareFrac: 0 }).W[0][0], 0.5 * Math.log(k / (n - k)), 'λ = 0 は ½ ln(k / (n − k))', 1e-5);
});
t('正則化を強くすると、重みは 0 に寄る', () => {
  const small = synth({ n: 600, seed: 3, W: TRUE_W, bias: TRUE_B });
  const norm = (f) => Math.sqrt(f.W.reduce((s, w) => s + w.reduce((q, v) => q + v * v, 0), 0));
  const a = norm(fitByCourse(small, { l2: 0 })),
    b = norm(fitByCourse(small, { l2: 0.01 })),
    c = norm(fitByCourse(small, { l2: 1 }));
  assert.ok(a > b && b > c && c > 0, [a, b, c].join(' '));
  assert.ok(c < a * 0.5);
});

console.log('[動かない項目・まれな印]');
t('そのコースで値が動かない項目の重みは 0（ほかのコースでは当てはめる）', () => {
  // 4 つ目の項目: 1 コースではいつも 0.7、ほかのコースでは乱数（効かない）
  const d = synth({ n: 6000, seed: 21, W: TRUE_W, bias: TRUE_B, extra: [(r, cc) => (cc === 0 ? 0.7 : r() - 0.5)] });
  const fit = fitByCourse(d, { l2: 1e-6 });
  assert.strictEqual(fit.W[0][3], 0);
  for (let cc = 1; cc < 6; cc++) assert.ok(fit.W[cc][3] !== 0 && Math.abs(fit.W[cc][3]) < 0.4, 'コース ' + (cc + 1) + ' ' + fit.W[cc][3]);
  // いつも 1 の項目（定数項を入れる所）は、どのコースでも 0（定数項は bias に入る）
  const one = synth({ n: 3000, seed: 22, W: TRUE_W, bias: TRUE_B, extra: [() => 1] });
  const f1 = fitByCourse(one, { l2: 1e-6 });
  for (let cc = 0; cc < 6; cc++) assert.strictEqual(f1.W[cc][3], 0);
  assert.deepStrictEqual(f1.rare, [], '動かない項目は「まれな印」には数えない');
});
t('まれな印（そのコースで 0.2% に満たない行だけが 1）には重みを付けない。よく出る印には付ける', () => {
  assert.strictEqual(RARE_FRAC, 0.002);
  // 4 つ目 = まれな印（0.05% の行で 1。1 の行の艇は必ず負ける作り = 当てはめれば大きな負の重みになる）
  // 5 つ目 = よく出る印（5% の行で 1）
  const n = 30000;
  const d = synth({ n, seed: 31, W: TRUE_W, bias: TRUE_B, extra: [(r) => (r() < 0.0005 ? 1 : 0), (r) => (r() < 0.05 ? 1 : 0)] });
  // まれな印の艇を、必ず負けにする
  for (let i = 0; i < n; i++) {
    const w = i * 6 + d.y[i];
    if (d.X[w * 5 + 3] === 1) d.y[i] = (d.y[i] + 1) % 6;
  }
  const fit = fitByCourse(d, { l2: 1e-6 });
  for (let cc = 0; cc < 6; cc++) {
    assert.strictEqual(fit.W[cc][3], 0, 'まれな印 コース ' + (cc + 1));
    assert.ok(fit.W[cc][4] !== 0, 'よく出る印 コース ' + (cc + 1));
  }
  assert.deepStrictEqual(fit.rare.map((x) => x[1]), [3, 3, 3, 3, 3, 3]);
  assert.deepStrictEqual(fit.rare.map((x) => x[0]), [0, 1, 2, 3, 4, 5]);
  // 決まりを外すと、大きな負の重みが付く（= この決まりが止めているもの）
  const raw = fitByCourse(d, { l2: 1e-6, rareFrac: 0 });
  assert.deepStrictEqual(raw.rare, []);
  assert.ok(raw.W.some((w) => w[3] < -2), raw.W.map((w) => w[3].toFixed(1)).join(' '));
});
t('ほとんどの行が 1 の印（まれに 0）も、まれな印の扱い。割合はコースごとに数える', () => {
  // 4 つ目: 1 コースだけ 0.05% の行で 0（ほかは 1）、ほかのコースは半々
  const d = synth({ n: 30000, seed: 41, W: TRUE_W, bias: TRUE_B, extra: [(r, cc) => (cc === 0 ? (r() < 0.0005 ? 0 : 1) : r() < 0.5 ? 1 : 0)] });
  const fit = fitByCourse(d, { l2: 1e-6 });
  assert.strictEqual(fit.W[0][3], 0);
  assert.deepStrictEqual(fit.rare, [[0, 3]]);
  for (let cc = 1; cc < 6; cc++) assert.ok(fit.W[cc][3] !== 0);
  // 続きの値（0 でも 1 でもない行が多い）は、まれな印ではない
  assert.deepStrictEqual(FIT.rare, []);
});

// ---------- レースごとの重み（2026-12-03。新しいレースを重く当てはめる時に使う）----------
console.log('[レースごとの重み]');
// d のレースを picks（レースの番号の並び。同じ番号が何度出てもよい）の順に並べたデータ
function pickRaces(d, picks) {
  const n = picks.length, rw = d.A * d.K;
  const out = { n, A: d.A, K: d.K, X: new Float32Array(n * rw), c: new Uint8Array(n * d.A), y: new Int32Array(n), off: d.off ? new Float32Array(n * d.A) : null, tabs: d.tabs.map(() => new Int32Array(n * d.A)), tabSize: d.tabSize };
  picks.forEach((i, q) => {
    out.X.set(d.X.subarray(i * rw, (i + 1) * rw), q * rw);
    out.c.set(d.c.subarray(i * d.A, (i + 1) * d.A), q * d.A);
    out.y[q] = d.y[i];
    if (d.off) out.off.set(d.off.subarray(i * d.A, (i + 1) * d.A), q * d.A);
    d.tabs.forEach((tb, j) => out.tabs[j].set(tb.subarray(i * d.A, (i + 1) * d.A), q * d.A));
  });
  return out;
}
const sameFit = (a, b, eps, msg) => {
  for (let cc = 0; cc < 6; cc++) {
    for (let k = 0; k < a.W[cc].length; k++) near(a.W[cc][k], b.W[cc][k], (msg || '') + ' コース ' + (cc + 1) + ' 項目 ' + k, eps);
    near(a.bias[cc] - a.bias[0], b.bias[cc] - b.bias[0], (msg || '') + ' 定数項 ' + (cc + 1), eps);
  }
};
const WSYN = synth({ n: 3000, seed: 20261203, W: TRUE_W, bias: TRUE_B });
const WFIT = fitByCourse(WSYN, { l2: 1e-4 });
t('重みなし (w を渡さない) と、どのレースも同じ重み（1 でも 2.5 でも）は同じ結果', () => {
  const one = fitByCourse(Object.assign({}, WSYN, { w: new Float64Array(WSYN.n).fill(1) }), { l2: 1e-4 });
  const big = fitByCourse(Object.assign({}, WSYN, { w: new Array(WSYN.n).fill(2.5) }), { l2: 1e-4 });
  sameFit(one, WFIT, 1e-12, '重み 1');
  near(one.loss, WFIT.loss, '損失', 1e-12);
  sameFit(big, WFIT, 1e-9, '重み 2.5');
  near(big.loss, WFIT.loss, '損失', 1e-9);
  assert.strictEqual(one.iters, WFIT.iters);
});
t('重み 2 のレース = 同じレースを 2 回入れたのと同じ（損失・そろえ方・正則化まで）', () => {
  // 3 レースごとに重み 1・2・3。同じデータを「その回数だけ並べた」ものと比べる
  const w = Array.from({ length: WSYN.n }, (_, i) => 1 + (i % 3));
  const picks = [];
  w.forEach((k, i) => { for (let q = 0; q < k; q++) picks.push(i); });
  const dup = fitByCourse(pickRaces(WSYN, picks), { l2: 1e-4, tol: 1e-10, maxIter: 2000 });
  const wtd = fitByCourse(Object.assign({}, WSYN, { w }), { l2: 1e-4, tol: 1e-10, maxIter: 2000 });
  sameFit(wtd, dup, 2e-5, '重み付き / 並べたデータ');
  near(wtd.loss, dup.loss, '損失（重みを付けた平均）', 1e-8);
  // 重みなしとは違う結果（= 重みが効いている）
  assert.ok(Math.abs(wtd.W[0][0] - WFIT.W[0][0]) > 1e-4, '重みなしと同じ: ' + wtd.W[0][0] + ' / ' + WFIT.W[0][0]);
  // 返す損失 = 重みを付けた平均（自分で計算した値と同じ）
  let num = 0, den = 0;
  for (let i = 0; i < WSYN.n; i++) { num -= w[i] * Math.log(probs(wtd, WSYN, i)[WSYN.y[i]]); den += w[i]; }
  near(wtd.loss, num / den, '返す損失', 1e-9);
});
t('重みがコースや項目の値と重なっていても、同じレースを並べたのと同じ（行の数・平均・標準偏差・まれな印の数え方）', () => {
  // 上のテストは、重みが項目と無関係なので、そろえ方（平均・標準偏差）に重みを掛け忘れても、ほぼ同じ答えになる。
  //   ここでは 2 艇のレース 600 で、重みと項目・コースを重ねる:
  //     重い組（重み 3）= 1 コース対 2 コース・項目 0 の平均 +2 / 軽い組（重み 1）= 1 コース対 3 コース・項目 0 の平均 −2
  //     項目 1 = 平均が 0 でない値（行の数を数え違えると、平均がずれる）
  //     項目 2 = ほとんど 1 の印。重み 30 のレース 1 つだけ、1 コースの艇が 0（重みを数えれば 1,227 行に 30 行 = まれでない）
  //   正則化を強くして（0.05）、そろえ方の違いが答えに出るようにする。
  const r = rng(71);
  const n = 600, K = 3;
  const X = new Float32Array(n * 2 * K), c = new Uint8Array(n * 2), y = new Int32Array(n), w = new Array(n);
  for (let i = 0; i < n; i++) {
    const heavy = i % 2 === 0;
    w[i] = heavy ? 3 : 1;
    c[i * 2] = 0;
    c[i * 2 + 1] = heavy ? 1 : 2;
    const u = [];
    for (let a = 0; a < 2; a++) {
      const o = (i * 2 + a) * K;
      X[o] = (heavy ? 2 : -2) + (r() * 2 - 1);
      X[o + 1] = (a === 0 ? 1 : 3) + r();
      X[o + 2] = 1;
      u.push(0.6 * X[o] + 0.4 * X[o + 1] - (a === 0 ? 0 : 0.8));
    }
    y[i] = r() < 1 / (1 + Math.exp(u[1] - u[0])) ? 0 : 1;
  }
  w[10] = 30;
  X[10 * 2 * K + 2] = 0;
  y[10] = 1;
  const d = { n, A: 2, K, X, c, y, off: null, tabs: [], tabSize: 36 };
  const picks = [];
  w.forEach((k, i) => { for (let q = 0; q < k; q++) picks.push(i); });
  assert.strictEqual(picks.length, 300 * 3 + 300 + 27); // 重い組の 1 レースを、重み 3 → 30 にした
  const opt = { l2: 0.05, tol: 1e-11, maxIter: 5000 };
  const dup = fitByCourse(pickRaces(d, picks), opt);
  const wtd = fitByCourse(Object.assign({}, d, { w }), opt);
  assert.ok(dup.converged && wtd.converged, '収束');
  for (const cc of [0, 1, 2]) for (let k = 0; k < K; k++) near(wtd.W[cc][k], dup.W[cc][k], 'コース ' + (cc + 1) + ' 項目 ' + k, 1e-6);
  for (const cc of [1, 2]) near(wtd.bias[cc] - wtd.bias[0], dup.bias[cc] - dup.bias[0], '定数項 ' + (cc + 1), 1e-6);
  near(wtd.loss, dup.loss, '損失', 1e-9);
  // まれな印の扱いも同じ: 1 コースの印（項目 2）は、重みを数えればまれでない → 重みが付く
  assert.deepStrictEqual(wtd.rare, dup.rare);
  assert.deepStrictEqual(wtd.rare, []);
  assert.ok(wtd.W[0][2] !== 0, '1 コースの印に重みが付いていない');
  // 重みを付けない当てはめとは、はっきり違う（= このデータで、重みが答えを動かしている）
  const plain = fitByCourse(d, opt);
  assert.ok(Math.abs(plain.W[0][0] - wtd.W[0][0]) > 1e-3, plain.W[0][0] + ' / ' + wtd.W[0][0]);
  assert.deepStrictEqual(plain.rare, [[0, 2]], '重みなしなら、600 行に 1 行の印はまれ');
});
t('重み 0 のレース = 入れないのと同じ', () => {
  const w = Array.from({ length: WSYN.n }, (_, i) => (i % 4 === 0 ? 0 : 1));
  const keep = [];
  w.forEach((k, i) => { if (k) keep.push(i); });
  const sub = fitByCourse(pickRaces(WSYN, keep), { l2: 1e-4, tol: 1e-10, maxIter: 2000 });
  const wtd = fitByCourse(Object.assign({}, WSYN, { w }), { l2: 1e-4, tol: 1e-10, maxIter: 2000 });
  sameFit(wtd, sub, 2e-5, '重み 0 / 抜いたデータ');
  near(wtd.loss, sub.loss, '損失', 1e-8);
});
t('重い方のレースに寄る（前半と後半で逆の重みのデータ。後半を重くすると、後半の重みに近づく）', () => {
  const flip = TRUE_W.map((r) => r.map((v) => -v));
  const a = synth({ n: 2000, seed: 51, W: TRUE_W, bias: TRUE_B });
  const b = synth({ n: 2000, seed: 52, W: flip, bias: TRUE_B });
  const both = pickRaces(a, Array.from({ length: 2000 }, (_, i) => i));
  const all = { n: 4000, A: 6, K: 3, X: new Float32Array(4000 * 18), c: new Uint8Array(4000 * 6), y: new Int32Array(4000), off: null, tabs: [], tabSize: 36 };
  all.X.set(both.X, 0); all.X.set(b.X, 2000 * 18);
  all.c.set(both.c, 0); all.c.set(b.c, 2000 * 6);
  all.y.set(both.y, 0); all.y.set(b.y, 2000);
  const even = fitByCourse(all, { l2: 1e-4 });
  const late = fitByCourse(Object.assign({}, all, { w: Array.from({ length: 4000 }, (_, i) => (i < 2000 ? 0.05 : 1)) }), { l2: 1e-4 });
  const early = fitByCourse(Object.assign({}, all, { w: Array.from({ length: 4000 }, (_, i) => (i < 2000 ? 1 : 0.05)) }), { l2: 1e-4 });
  assert.ok(Math.abs(even.W[0][0]) < 0.3, '同じ重みなら打ち消し合う: ' + even.W[0][0]);
  // 元の重み: 1 コースの項目 0 = +1.2（後半は −1.2）、5 コースの項目 1 = −1.1（後半は +1.1。勝つことの少ないコースなので誤差が大きい）
  assert.ok(late.W[0][0] < -0.8 && late.W[4][1] > 0.4, '後半を重く: ' + late.W[0][0] + ' / ' + late.W[4][1]);
  assert.ok(early.W[0][0] > 0.8 && early.W[4][1] < -0.4, '前半を重く: ' + early.W[0][0] + ' / ' + early.W[4][1]);
});
t('まれな印の数え方にも重みが掛かる（重みの大きいレースにだけ出る印は、まれでない）', () => {
  // 4 つ目の項目: 始めの 30 レース（全体の 1%）の 1 コースの艇だけ 1。同じ重みなら 1% → まれでない。
  //   その 30 レースの重みを 0.1 にすると 0.1% 相当 → まれな印（重み 0）。逆に、0.1% の印のレースを 50 倍に重くすると、まれでない
  const mark = (limit) => synth({ n: 3000, seed: 61, W: TRUE_W, bias: TRUE_B, extra: [(r, cc, row) => (cc === 0 && row < limit * 6 ? 1 : 0)] });
  const d = mark(30);
  assert.deepStrictEqual(fitByCourse(d, { l2: 1e-4 }).rare, [], '同じ重み: 1% の印はまれでない');
  const light = fitByCourse(Object.assign({}, d, { w: Array.from({ length: 3000 }, (_, i) => (i < 30 ? 0.1 : 1)) }), { l2: 1e-4 });
  assert.deepStrictEqual(light.rare, [[0, 3]], '印のレースが軽い → まれな印');
  assert.strictEqual(light.W[0][3], 0);
  const d3 = mark(3);
  assert.deepStrictEqual(fitByCourse(d3, { l2: 1e-4 }).rare, [[0, 3]], '同じ重み: 0.1% の印はまれ');
  const heavy = fitByCourse(Object.assign({}, d3, { w: Array.from({ length: 3000 }, (_, i) => (i < 3 ? 50 : 1)) }), { l2: 1e-4 });
  assert.deepStrictEqual(heavy.rare, [], '印のレースが重い → まれでない');
});
t('重みの形が違う時は例外（長さ・負・数でない・合計 0）', () => {
  const bad = (w, re) => assert.throws(() => fitByCourse(Object.assign({}, WSYN, { w }), { l2: 1e-4 }), re);
  bad(new Array(WSYN.n - 1).fill(1), /同じ長さ/);
  bad(new Array(WSYN.n).fill(1).map((v, i) => (i === 7 ? -1 : v)), /0 以上の数/);
  bad(new Array(WSYN.n).fill(1).map((v, i) => (i === 7 ? NaN : v)), /0 以上の数/);
  bad(new Array(WSYN.n).fill(1).map((v, i) => (i === 7 ? Infinity : v)), /0 以上の数/);
  bad(new Array(WSYN.n).fill(0), /合計が 0/);
});

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
