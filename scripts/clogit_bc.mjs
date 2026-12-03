/**
 * 条件付きロジット（レースごとの softmax）を、コースごとに別の重みで当てはめる（2026-12-01）。
 *
 *   u = off + b[c] + W[c]・x + Σ_t T_t[列_t]      p = softmax(u)      損失 = −log p_当たり の平均 + (λ/2)(|W|² + |T|²)
 *     c = その選択肢（艇）のコース 0〜5、x = 項目 K 個、T_t = 共通の表（2 着・3 着の「前の着のコース × 自分のコース」など）
 *
 * 使うのは scripts/fit_l2_weights.mjs の fit-model（1 着・2 着・3 着の重みの当てはめ）。式はアプリの l2Predict
 * （重み × 特徴量の和 + コースの事前分布）と、買い目の計算 (src/analysis/bet_generation.js) と同じ。
 *
 * 数値の決まり:
 *   - 項目は、コースごとに平均 0・標準偏差 1 にそろえてから当てはめる（λ はそろえた後の重みに掛かる）。
 *     返す重みは、そろえる前の値にそのまま掛ける形に戻してある（定数項は bias に入る）。
 *   - そのコースで動かない項目（標準偏差 0）の重みは 0。
 *   - まれな印の重みも 0: そのコースで、値が 0 でも 1 でもない行・0 でない行・1 でない行のどれかが RARE_FRAC（0.2%）に
 *     満たない項目（= ほとんどの行が 0、またはほとんどの行が 1 の印）。まれな印は、当てはめに使える行が数十しか無く、
 *     たまたまの大きな重みが付く（2026-12-01: 「集計に無い選手」の印に、コースによって −5.6〜+6.8 が付いていた。
 *     新人は 6 コースからしか出ないので、ほかのコースでは数行しか無い）。重みを 0 にすると、その行は「ふつうの値」の扱いになる。
 *   - 解き方は L-BFGS（記憶 12 個）+ 後戻りの直線探索。凸なので、初めの値に依らず同じ所に着く。
 *   - レースごとの重み（data.w。2026-12-03）: 損失は「重み × −log p」の合計 ÷ 重みの合計。そろえる時の平均・標準偏差と、
 *     まれな印の数え方にも同じ重みを使う（重み 2 のレース = 同じレースを 2 回入れたのと同じ。重み 0 = 入れないのと同じ）。
 *     無ければ、どのレースも同じ重み（今までと同じ結果）。
 */

export const RARE_FRAC = 0.002;

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/**
 * L-BFGS。f(theta) → { loss, grad }（grad は Float64Array）。戻り値: { x, loss, iters, converged }
 */
export function lbfgs(f, x0, { maxIter = 400, tol = 1e-7, m = 12 } = {}) {
  const n = x0.length;
  let x = Float64Array.from(x0);
  let { loss, grad } = f(x);
  const S = [], Y = [], RHO = [];
  let iters = 0, converged = false;
  for (; iters < maxIter; iters++) {
    let gmax = 0;
    for (let i = 0; i < n; i++) gmax = Math.max(gmax, Math.abs(grad[i]));
    if (gmax < tol) {
      converged = true;
      break;
    }
    // 2 段の再帰で、進む向き d = −H・g
    const q = Float64Array.from(grad);
    const al = new Array(S.length);
    for (let k = S.length - 1; k >= 0; k--) {
      al[k] = RHO[k] * dot(S[k], q);
      for (let i = 0; i < n; i++) q[i] -= al[k] * Y[k][i];
    }
    if (S.length) {
      const k = S.length - 1;
      const g = dot(S[k], Y[k]) / dot(Y[k], Y[k]);
      for (let i = 0; i < n; i++) q[i] *= g;
    }
    for (let k = 0; k < S.length; k++) {
      const be = RHO[k] * dot(Y[k], q);
      for (let i = 0; i < n; i++) q[i] += (al[k] - be) * S[k][i];
    }
    const d = q;
    for (let i = 0; i < n; i++) d[i] = -d[i];
    let gd = dot(grad, d);
    if (!(gd < 0)) {
      // 向きが悪い（数値の誤差）: 記憶を捨てて、最急降下にする
      S.length = Y.length = RHO.length = 0;
      for (let i = 0; i < n; i++) d[i] = -grad[i];
      gd = -dot(grad, grad);
    }
    let step = S.length ? 1 : Math.min(1, 1 / Math.sqrt(-gd));
    let nx = null, nf = null;
    for (let tries = 0; tries < 40; tries++) {
      nx = new Float64Array(n);
      for (let i = 0; i < n; i++) nx[i] = x[i] + step * d[i];
      nf = f(nx);
      if (Number.isFinite(nf.loss) && nf.loss <= loss + 1e-4 * step * gd) break;
      step *= 0.5;
      nf = null;
    }
    if (!nf) break; // これ以上は下がらない
    const s = new Float64Array(n), y = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      s[i] = nx[i] - x[i];
      y[i] = nf.grad[i] - grad[i];
    }
    const sy = dot(s, y);
    if (sy > 1e-12) {
      S.push(s);
      Y.push(y);
      RHO.push(1 / sy);
      if (S.length > m) {
        S.shift();
        Y.shift();
        RHO.shift();
      }
    }
    const dec = loss - nf.loss;
    x = nx;
    loss = nf.loss;
    grad = nf.grad;
    if (dec < 1e-10 * Math.max(1, Math.abs(loss))) {
      converged = true;
      iters++;
      break;
    }
  }
  return { x, loss, iters, converged };
}

// レースごとの重みを、平均 1 にそろえる（無ければ null）。0 以上の有限の数だけ。合計が 0 なら例外
function raceWeights(w, n) {
  if (w == null) return null;
  if (w.length !== n) throw new Error('fitByCourse: 重み w は、レースの数（' + n + '）と同じ長さ');
  let sum = 0;
  for (let i = 0; i < n; i++) {
    if (!(Number.isFinite(w[i]) && w[i] >= 0)) throw new Error('fitByCourse: 重み w は 0 以上の数（' + i + ' 番目 = ' + w[i] + '）');
    sum += w[i];
  }
  if (!(sum > 0)) throw new Error('fitByCourse: 重み w の合計が 0');
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = (w[i] * n) / sum;
  return out;
}

/**
 * コースごとの重みの当てはめ。
 *   data = { n（レースの数）, A（1 レースの選択肢の数）, K（項目の数）,
 *            X: Float32Array(n*A*K), c: Uint8Array(n*A)（コース 0〜5）, y: Int32Array(n)（当たりの選択肢 0〜A−1）,
 *            off: Float32Array(n*A) | null, tabs: [Int32Array(n*A)]（共通の表の列 0〜tabSize−1。無ければ []）, tabSize（既定 36）}
 *   戻り値: { W: [6][K]（そろえる前の項目に掛ける重み）, bias: [6], T: [tabs.length][tabSize], loss（正則化なしの平均）, iters, converged,
 *             rare: [[コース 0〜5, 項目の番号]]（まれな印として重みを 0 にした所）}
 *   data.w = レースごとの重み（Float64Array(n) か配列。0 以上。無ければ、どのレースも同じ重み）。平均が 1 になるように
 *            そろえて使う（大きさをそろって何倍にしても、結果は同じ）。loss は、重みを付けた平均。
 *   rareFrac = まれな印とみなす割合（既定 RARE_FRAC。0 にすると、この決まりを使わない）
 */
export function fitByCourse(data, { l2 = 3e-5, maxIter = 400, tol = 1e-7, rareFrac = RARE_FRAC } = {}) {
  const { n, A, K, X, c, y } = data;
  const off = data.off || null;
  const tabs = data.tabs || [];
  const TS = data.tabSize || 36;
  const NT = tabs.length;
  const rows = n * A;
  const wt = raceWeights(data.w, n); // null = どのレースも 1
  // コースごとの平均と標準偏差（レースの重みを付けて数える）
  const cnt = new Float64Array(6), mu = new Float64Array(6 * K), sd = new Float64Array(6 * K);
  const non0 = new Float64Array(6 * K), non1 = new Float64Array(6 * K); // 0 でない行・1 でない行の数
  for (let r = 0; r < rows; r++) {
    const cc = c[r], o = r * K, p = cc * K;
    const ww = wt ? wt[(r / A) | 0] : 1;
    cnt[cc] += ww;
    for (let k = 0; k < K; k++) {
      const v = X[o + k];
      mu[p + k] += ww * v;
      if (v !== 0) non0[p + k] += ww;
      if (v !== 1) non1[p + k] += ww;
    }
  }
  for (let cc = 0; cc < 6; cc++) for (let k = 0; k < K; k++) mu[cc * K + k] /= Math.max(1, cnt[cc]);
  for (let r = 0; r < rows; r++) {
    const cc = c[r], o = r * K, p = cc * K;
    const ww = wt ? wt[(r / A) | 0] : 1;
    for (let k = 0; k < K; k++) {
      const v = X[o + k] - mu[p + k];
      sd[p + k] += ww * v * v;
    }
  }
  for (let i = 0; i < 6 * K; i++) sd[i] = Math.sqrt(sd[i] / Math.max(1, cnt[Math.floor(i / K)]));
  const live = new Uint8Array(6 * K);
  const rare = [];
  for (let i = 0; i < 6 * K; i++) {
    live[i] = sd[i] >= 1e-9 ? 1 : 0;
    // まれな印（ほとんどの行が 0、またはほとんどの行が 1）には重みを付けない
    const cc = Math.floor(i / K);
    if (live[i] && rareFrac > 0 && Math.min(non0[i], non1[i]) < rareFrac * cnt[cc]) {
      live[i] = 0;
      rare.push([cc, i - cc * K]);
    }
  }

  const P = 6 * K + 6 + NT * TS; // [そろえた後の重み 6×K | 定数項 6 | 表]
  const wr = new Float64Array(6 * K), cst = new Float64Array(6);
  const u = new Float64Array(A);
  const gwr = new Float64Array(6 * K), gcst = new Float64Array(6);
  let lastRaw = 0;
  const f = (th) => {
    // そろえる前の項目に掛ける形に直す
    for (let cc = 0; cc < 6; cc++) {
      let s = th[6 * K + cc];
      for (let k = 0; k < K; k++) {
        const i = cc * K + k;
        const w = live[i] ? th[i] / sd[i] : 0;
        wr[i] = w;
        s -= w * mu[i];
      }
      cst[cc] = s;
    }
    gwr.fill(0);
    gcst.fill(0);
    const grad = new Float64Array(P);
    let loss = 0;
    for (let i = 0; i < n; i++) {
      let mx = -Infinity;
      for (let a = 0; a < A; a++) {
        const r = i * A + a, cc = c[r], o = r * K, p = cc * K;
        let s = cst[cc] + (off ? off[r] : 0);
        for (let k = 0; k < K; k++) s += wr[p + k] * X[o + k];
        for (let t = 0; t < NT; t++) s += th[6 * K + 6 + t * TS + tabs[t][r]];
        u[a] = s;
        if (s > mx) mx = s;
      }
      let sum = 0;
      for (let a = 0; a < A; a++) {
        u[a] = Math.exp(u[a] - mx);
        sum += u[a];
      }
      const ww = wt ? wt[i] : 1;
      loss -= ww * Math.log(Math.max(u[y[i]] / sum, 1e-300));
      if (ww === 0) continue;
      for (let a = 0; a < A; a++) {
        const r = i * A + a, cc = c[r], o = r * K, p = cc * K;
        const d = ww * (u[a] / sum - (a === y[i] ? 1 : 0));
        gcst[cc] += d;
        for (let k = 0; k < K; k++) gwr[p + k] += d * X[o + k];
        for (let t = 0; t < NT; t++) grad[6 * K + 6 + t * TS + tabs[t][r]] += d;
      }
    }
    loss /= n;
    lastRaw = loss;
    let reg = 0;
    for (let cc = 0; cc < 6; cc++) {
      grad[6 * K + cc] = gcst[cc] / n;
      for (let k = 0; k < K; k++) {
        const i = cc * K + k;
        grad[i] = live[i] ? (gwr[i] - mu[i] * gcst[cc]) / sd[i] / n + l2 * th[i] : 0;
        reg += th[i] * th[i];
      }
    }
    for (let j = 6 * K + 6; j < P; j++) {
      grad[j] = grad[j] / n + l2 * th[j];
      reg += th[j] * th[j];
    }
    return { loss: loss + 0.5 * l2 * reg, grad };
  };
  const r = lbfgs(f, new Float64Array(P), { maxIter, tol });
  f(r.x); // wr・cst を、着いた所の値にする
  const W = [], bias = [], T = [];
  for (let cc = 0; cc < 6; cc++) {
    W.push(Array.from(wr.subarray(cc * K, (cc + 1) * K)));
    bias.push(cst[cc]);
  }
  for (let t = 0; t < NT; t++) T.push(Array.from(r.x.subarray(6 * K + 6 + t * TS, 6 * K + 6 + (t + 1) * TS)));
  return { W, bias, T, loss: lastRaw, iters: r.iters, converged: r.converged, rare };
}
