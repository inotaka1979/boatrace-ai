#!/usr/bin/env node
/**
 * 学習の層 (L2) の最初の重み（assets/app.js の L2_INIT_WEIGHTS）を、過去のレースで当てはめる（2026-11-30）。
 *
 * 2 段階:
 *   1) 特徴量を作る — アプリの実物 (predictRace → getL2Features) を、本番と同じ入力で過去日に流す
 *        node scripts/fit_l2_weights.mjs features --up <dir> \
 *             --handbook 20260501:<fan2604 の json> --handbook 20261101:data/db/racerDB.json \
 *             --from 20260601 --to 20261128 --out <features.jsonl>
 *   2) 当てはめる — 条件付きロジット（レースごとの softmax）。前半で当てはめて後半で確かめ、全期間の重みも出す
 *        node scripts/fit_l2_weights.mjs fit --in <features.jsonl> --from 20260716 --split 20261001 --to 20261128
 *   3) 確かめる — 1) の記録には、その時のアプリの最終の確率・印・3 連単の買い目も入っている。期間を切って集計する
 *        node scripts/fit_l2_weights.mjs eval --in <features.jsonl> --from 20261001 --to 20261128
 *      前半だけで当てはめた重みを後半で確かめる時は、1) を --weights <json>（{"weights":[…]}。fit --save で書ける）で
 *      流し直す（アプリの L2 の重みだけを差し替える。特徴量は重みに依らないので、当てはめ直しには要らない）。
 *   4) 2 着・3 着の計算（src/analysis/bet_generation.js の ORDER_MODEL）を当てはめる — 1) の記録（着順 o3 つき）から
 *        node scripts/fit_l2_weights.mjs fit-order --in <features.jsonl> --from 20260716 --split 20261001 --to 20261128 [--save <order.json>]
 *      前半だけで当てはめた表を後半で確かめる時は、1) を --order <order.json> で流し直して 3) で集計する
 *      （アプリの ORDER_MODEL だけを差し替える。買い目はアプリの実物が作る）。
 *      1) に --no-previews を付けると、展示・気象なし（朝の予想）で流す。--no-order は、2 着・3 着の計算を使わない
 *      （それまでの Plackett–Luce。比べる時の「前」）。--bet-method prob|formation|box|auto は買い目方式（既定は prob = 確率順）。
 *
 * 入力:
 *   <dir> = 上流 (openapi) の過去日のファイルを置いた所。<dir>/{programs,previews,results}/YYYYMMDD.json
 *     （https://boatraceopenapi.github.io/{programs,previews,results}/v2/YYYY/YYYYMMDD.json を 1 日 1 件ずつ保存したもの）
 *   --handbook <使い始める日>:<json> = その日から使う期別成績（data/db/racerDB.json と同じ形 = scripts/build_db.py の出力）。
 *     **集計期間が、使い始める日より前に終わっているものだけ**を渡す（未来の成績を特徴量に混ぜない）。
 *     例: fan2604 = 集計 2025-11-01〜2026-04-30 → 2026-05-01 から / fan2610 = 集計 2026-05-01〜10-31 → 2026-11-01 から。
 *
 * 特徴量を作る時の状態（= 入れたばかりの端末が、その日の朝に持っているもの）:
 *   - 選手 DB: その時点の期別成績を、アプリの起動時の読み込み (assets/app.js の _racerDbTask) と同じ写し方で重ねる
 *   - 直近の着順 (recentResults): 前の日までの結果の、新しい 20 走（data/db/racerDB.json が毎朝配るものと同じ）
 *   - 場のコース別 1 着率: 直前 45 日の結果から（data/db/stadiumDB.json = scripts/aggregate_form.py と同じ数え方）
 *   - 展示・気象: 上流の過去日の previews
 *   端末で積む値（対戦成績など）は入れない。--from から 45 日は、場の成績と直近の着順がそろっていないので、
 *   当てはめには使わない（fit の --from を 45 日後ろにする）。
 *
 * 当てはめの式（アプリの l2Predict・端末の学習 l2Update と同じ）:
 *   p_i = softmax_i( log(コースの事前分布[コース_i]) + w・x_i )     損失 = −log p_勝った艇 の平均 + (λ/2)|w|²
 *   λ = 6e-4（端末の学習の L2_LAMBDA 1e-4 × 6 艇と同じ強さ）。レース内で差が付かない特徴量の重みは 0 にする。
 *
 * 2 着・3 着の当てはめの式（アプリの buildTrifectaProbDist と同じ。c = 進入コース、x = L2 の特徴量）:
 *   P(2 着 = j | 1 着 = i)           = softmax_{j≠i}( t2[ci][cj] + w2・x_j )
 *   P(3 着 = k | 1 着 = i・2 着 = j) = softmax_{k≠i,j}( t3a[ci][ck] + t3b[cj][ck] + w3・x_k )
 *   どちらも条件付きロジット（実際に 1 着・2 着だった艇を除いた中から選ぶ）。λ = 1e-3。
 *
 * 記録と結果: docs/BACKTEST.md「学習の層の最初の重み」「2 着・3 着の計算」。
 */

'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

const COURSE_WIN_RATE = [0.55, 0.14, 0.12, 0.11, 0.06, 0.02]; // assets/app.js の COURSE_WIN_RATE（テストで同じ値か確かめる）
const L2_REG = 6e-4;
const ORDER_REG = 1e-3; // 2 着・3 着の当てはめの正則化
const BET_METHODS = ['prob', 'formation', 'box', 'auto']; // features --bet-method（アプリの設定「買い目方式」。EV は使わない）
const STADIUM_WINDOW_DAYS = 45;
const RECENT_KEEP = 20;

// ---------- 当てはめ（条件付きロジット。ニュートン法）----------

// 連立一次方程式 A x = b（部分ピボットつきの掃き出し）。A・b は書き換えない。
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => row.concat([b[i]]));
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-14) throw new Error('solve: 行列が特異（列 ' + c + '）');
    if (piv !== c) [M[piv], M[c]] = [M[c], M[piv]];
    for (let r = c + 1; r < n; r++) {
      const k = M[r][c] / M[c][c];
      if (k) for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let j = r + 1; j < n; j++) s -= M[r][j] * x[j];
    x[r] = s / M[r][r];
  }
  return x;
}

// 逆行列の対角（標準誤差に使う）
function inverseDiagonal(A) {
  const n = A.length;
  const out = new Array(n);
  for (let k = 0; k < n; k++) {
    const e = new Array(n).fill(0);
    e[k] = 1;
    out[k] = solve(A, e)[k];
  }
  return out;
}

function softmax(z) {
  let mx = -Infinity;
  for (const v of z) if (v > mx) mx = v;
  const e = z.map((v) => Math.exp(v - mx));
  const s = e.reduce((a, v) => a + v, 0);
  return e.map((v) => v / s);
}

/**
 * races = [{ x: number[][]（艇 × 特徴量）, off: number[]（艇ごとのオフセット）, win: 勝った艇の位置 }]
 * 返り値: { beta, se, iterations, logLoss }（logLoss は正則化の項を含まない平均）
 */
function fitConditionalLogit(races, opts) {
  const o = opts || {};
  const l2 = o.l2 != null ? o.l2 : L2_REG;
  const maxIter = o.maxIter || 100;
  if (!races.length) throw new Error('fit: レースが無い');
  const K = races[0].x[0].length;
  let beta = new Array(K).fill(0);
  let H = null;
  let iterations = 0;
  for (; iterations < maxIter; iterations++) {
    const g = new Array(K).fill(0);
    H = Array.from({ length: K }, () => new Array(K).fill(0));
    for (const r of races) {
      const p = softmax(r.x.map((xi, i) => r.off[i] + xi.reduce((a, v, k) => a + v * beta[k], 0)));
      const xbar = new Array(K).fill(0);
      for (let i = 0; i < r.x.length; i++) {
        const xi = r.x[i], pi = p[i], d = pi - (i === r.win ? 1 : 0);
        for (let a = 0; a < K; a++) {
          const va = xi[a];
          if (!va) continue;
          g[a] += d * va;
          xbar[a] += pi * va;
          const Ha = H[a], w = pi * va;
          for (let b = a; b < K; b++) Ha[b] += w * xi[b];
        }
      }
      for (let a = 0; a < K; a++) {
        if (!xbar[a]) continue;
        const Ha = H[a];
        for (let b = a; b < K; b++) Ha[b] -= xbar[a] * xbar[b];
      }
    }
    const N = races.length;
    for (let a = 0; a < K; a++) {
      g[a] = g[a] / N + l2 * beta[a];
      for (let b = a; b < K; b++) {
        H[a][b] = H[a][b] / N + (a === b ? l2 : 0);
        H[b][a] = H[a][b];
      }
    }
    const step = solve(H, g);
    beta = beta.map((v, k) => v - step[k]);
    if (Math.max(...step.map(Math.abs)) < 1e-10) {
      iterations++;
      break;
    }
  }
  const N = races.length;
  const se = inverseDiagonal(H.map((row) => row.map((v) => v * N))).map((v) => Math.sqrt(Math.max(v, 0)));
  return { beta, se, iterations, logLoss: logLoss(races, beta) };
}

function logLoss(races, beta) {
  let s = 0;
  for (const r of races) {
    const p = softmax(r.x.map((xi, i) => r.off[i] + xi.reduce((a, v, k) => a + v * beta[k], 0)));
    s += -Math.log(Math.max(p[r.win], 1e-12));
  }
  return s / races.length;
}

// レース内で差が付かない特徴量（どのレースでも全艇が同じ値）の位置
function constantWithinRace(races) {
  const K = races[0].x[0].length;
  const out = [];
  for (let k = 0; k < K; k++) {
    if (races.every((r) => r.x.every((xi) => xi[k] === r.x[0][k]))) out.push(k);
  }
  return out;
}

// 配る値: 小数 2 桁。レース内で差が付かない特徴量は 0
function roundWeights(beta, dead) {
  return beta.map((v, k) => (dead.includes(k) ? 0 : Math.round(v * 100) / 100 + 0));
}

// 特徴量の記録 1 行 → 当てはめの入力。オフセットは、アプリの l2Predict と同じく特徴量 courseNorm（index 3 = コース / 6）から。
function toRace(row) {
  const win = row.b.indexOf(row.win);
  if (win < 0) return null;
  const off = row.f.map((fi, i) => {
    let c = Math.round((fi[3] || 0) * 6);
    if (!(c >= 1 && c <= 6)) c = i + 1;
    return Math.log(COURSE_WIN_RATE[c - 1]);
  });
  return { x: row.f, off, win, d: row.d };
}

function readRows(file, from, to) {
  const rows = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    const r = JSON.parse(line);
    if (r.d < from || r.d > to || r.b.length !== 6) continue; // 6 艇そろったレースだけ
    const race = toRace(r);
    if (race) rows.push(race);
  }
  return rows;
}

// 記録（features の出力）から、アプリの最終の予想の成績を集計する
function evalRows(file, from, to) {
  let n = 0, ll = 0, top = 0, c1n = 0, c1p = 0, c1y = 0, triN = 0, triBets = 0, triHit = 0, triPay = 0;
  let exaN = 0, exaBets = 0, exaHit = 0, exaPay = 0;
  const types = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    const r = JSON.parse(line);
    if (r.d < from || r.d > to || r.b.length !== 6 || !Array.isArray(r.p)) continue;
    const wi = r.b.indexOf(r.win);
    if (wi < 0) continue;
    const sum = r.p.reduce((a, v) => a + v, 0);
    const p = r.p.map((v) => v / sum);
    n++;
    ll += -Math.log(Math.max(p[wi], 1e-12));
    if (p.indexOf(Math.max(...p)) === wi) top++;
    r.c.forEach((c, i) => {
      if (c !== 1) return;
      c1n++; c1p += p[i]; if (i === wi) c1y++;
    });
    if (r.tp && r.ntri > 0) {
      triN++; triBets += r.ntri;
      if (r.tri >= 0) { triHit++; triPay += r.tp; }
    }
    if (r.xp && r.nex > 0) {
      exaN++; exaBets += r.nex;
      if (r.ex >= 0) { exaHit++; exaPay += r.xp; }
    }
    types[r.t] = (types[r.t] || 0) + 1;
  }
  if (!n) throw new Error('eval: 期間内のレースが無い（--weights なしの古い記録には p が無い）');
  return {
    races: n, from, to, logLoss: ll / n, topHit: top / n,
    course1: { predicted: c1p / c1n, actual: c1y / c1n },
    trifecta: triN ? { races: triN, pointsPerRace: triBets / triN, hitRate: triHit / triN, roi: triPay / (triBets * 100) } : null,
    exacta: exaN ? { races: exaN, pointsPerRace: exaBets / exaN, hitRate: exaHit / exaN, roi: exaPay / (exaBets * 100) } : null,
    raceTypes: Object.fromEntries(Object.entries(types).map(([k, v]) => [k, v / n])),
  };
}

// ---------- 2 着・3 着の計算の当てはめ ----------

// 記録 1 行 → 2 着・3 着それぞれの「選ぶ問題」。x = [コースの表の one-hot, L2 の特徴量]。
//   2 着: 1 着の艇を除いた 5 艇から。表の列 = (1 着のコース − 1) × 6 + (自分のコース − 1)。
//   3 着: 1・2 着の艇を除いた 4 艇から。表の列 = t3a が 0〜35（1 着 × 自分）・t3b が 36〜71（2 着 × 自分）。
//   着順 (o3) が違う 3 艇で、進入コースが 1〜6 の重なりなし（= 6 艇そろっている）のレースだけ。
function toOrderRaces(row) {
  if (!Array.isArray(row.o3) || !Array.isArray(row.c)) return null;
  const pos = row.o3.map((bn) => row.b.indexOf(bn));
  if (pos.some((i) => i < 0) || new Set(pos).size !== 3) return null;
  const c = row.c;
  if (c.length !== 6 || c.slice().sort().join('') !== '123456') return null;
  const [i1, i2, i3] = pos;
  const K = row.f[0].length;
  const oneHot = (n, at) => {
    const v = new Array(n).fill(0);
    for (const k of at) v[k] = 1;
    return v;
  };
  const alt2 = [0, 1, 2, 3, 4, 5].filter((j) => j !== i1);
  const alt3 = alt2.filter((j) => j !== i2);
  return {
    d: row.d, K,
    second: {
      x: alt2.map((j) => oneHot(36, [(c[i1] - 1) * 6 + (c[j] - 1)]).concat(row.f[j])),
      off: alt2.map(() => 0), win: alt2.indexOf(i2), d: row.d,
      // 今の計算 (Plackett–Luce) が、実際の 2 着に付けていた確率
      pl: row.p ? row.p[i2] / Math.max(1e-12, 1 - row.p[i1]) : null,
    },
    third: {
      x: alt3.map((k) => oneHot(72, [(c[i1] - 1) * 6 + (c[k] - 1), 36 + (c[i2] - 1) * 6 + (c[k] - 1)]).concat(row.f[k])),
      off: alt3.map(() => 0), win: alt3.indexOf(i3), d: row.d,
      pl: row.p ? row.p[i3] / Math.max(1e-12, 1 - row.p[i1] - row.p[i2]) : null,
    },
  };
}

function readOrderRows(file, from, to) {
  const rows = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    const r = JSON.parse(line);
    if (r.d < from || r.d > to) continue;
    const o = toOrderRaces(r);
    if (o) rows.push(o);
  }
  return rows;
}

const round2 = (v) => Math.round(v * 100) / 100 + 0;
// 当てはめた係数 → アプリの ORDER_MODEL の形（小数 2 桁。表は [前の着のコース − 1][自分のコース − 1]）
function orderModelFrom(beta2, beta3, K) {
  const table = (beta, at) => [0, 1, 2, 3, 4, 5].map((a) => [0, 1, 2, 3, 4, 5].map((b) => (a === b ? 0 : round2(beta[at + a * 6 + b]))));
  return {
    t2: table(beta2, 0), t3a: table(beta3, 0), t3b: table(beta3, 36),
    w2: beta2.slice(36, 36 + K).map(round2), w3: beta3.slice(72, 72 + K).map(round2),
  };
}

// ORDER_MODEL の形 → 係数（丸めた値での logloss を測るため）
function orderBetas(m) {
  const flat = (t) => t.reduce((a, row) => a.concat(row), []);
  return { beta2: flat(m.t2).concat(m.w2), beta3: flat(m.t3a).concat(flat(m.t3b), m.w3) };
}

function meanPlLoss(races) {
  const v = races.filter((r) => r.pl != null);
  return v.length ? v.reduce((a, r) => a - Math.log(Math.max(r.pl, 1e-12)), 0) / v.length : null;
}

function runFitOrder(a) {
  const all = readOrderRows(a.in, a.from, a.to);
  if (!all.length) throw new Error('fit-order: 期間内に、着順 (o3) の付いた 6 艇のレースが無い（features を流し直す）');
  const K = all[0].K;
  const fitBoth = (rows) => {
    const f2 = fitConditionalLogit(rows.map((r) => r.second), { l2: ORDER_REG });
    const f3 = fitConditionalLogit(rows.map((r) => r.third), { l2: ORDER_REG });
    return { f2, f3, model: orderModelFrom(f2.beta, f3.beta, K) };
  };
  const out = { races: all.length, from: a.from, to: a.to, l2: ORDER_REG, features: K };
  if (a.split) {
    const train = all.filter((r) => r.d < a.split), test = all.filter((r) => r.d >= a.split);
    if (!train.length || !test.length) throw new Error('fit-order: --split で分けた片方が空');
    const ft = fitBoth(train);
    const rb = orderBetas(ft.model);
    out.holdout = {
      split: a.split, trainRaces: train.length, testRaces: test.length, model: ft.model,
      // 後半の「実際の 2 着（3 着）に付けた確率」の −log の平均。pl = 今の計算 (Plackett–Luce)
      second: { model: logLoss(test.map((r) => r.second), ft.f2.beta), rounded: logLoss(test.map((r) => r.second), rb.beta2), pl: meanPlLoss(test.map((r) => r.second)) },
      third: { model: logLoss(test.map((r) => r.third), ft.f3.beta), rounded: logLoss(test.map((r) => r.third), rb.beta3), pl: meanPlLoss(test.map((r) => r.third)) },
    };
  }
  const fa = fitBoth(all);
  const rb = orderBetas(fa.model);
  out.full = {
    model: fa.model,
    second: { model: fa.f2.logLoss, rounded: logLoss(all.map((r) => r.second), rb.beta2), pl: meanPlLoss(all.map((r) => r.second)) },
    third: { model: fa.f3.logLoss, rounded: logLoss(all.map((r) => r.third), rb.beta3), pl: meanPlLoss(all.map((r) => r.third)) },
    se2: fa.f2.se.slice(36, 36 + K), se3: fa.f3.se.slice(72, 72 + K),
  };
  if (a.names) out.names = a.names;
  // --save: {"order": ORDER_MODEL の形} で書く（features --order に渡せる）。--split がある時は前半だけで当てはめた値
  if (a.save) fs.writeFileSync(a.save, JSON.stringify({ order: out.holdout ? out.holdout.model : out.full.model, fit: { from: a.from, to: a.split ? a.split : a.to, split: !!a.split } }) + '\n');
  return out;
}

// ORDER_MODEL の形か（表 6 × 6 が 3 つ・重み 2 本が同じ長さ・どれも有限の数）
function isOrderModel(m, K) {
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  const tab = (t) => Array.isArray(t) && t.length === 6 && t.every((row) => Array.isArray(row) && row.length === 6 && row.every(num));
  return !!m && tab(m.t2) && tab(m.t3a) && tab(m.t3b) && Array.isArray(m.w2) && Array.isArray(m.w3)
    && m.w2.length === K && m.w3.length === K && m.w2.every(num) && m.w3.every(num);
}

// アプリのソースに貼る形（src/analysis/bet_generation.js の ORDER_MODEL）
function formatOrderModel(m) {
  const tab = (t) => '[\n' + t.map((row) => '    [' + row.join(', ') + '],\n').join('') + '  ]';
  return 'var ORDER_MODEL = {\n  t2: ' + tab(m.t2) + ',\n  t3a: ' + tab(m.t3a) + ',\n  t3b: ' + tab(m.t3b)
    + ',\n  w2: [' + m.w2.join(', ') + '],\n  w3: [' + m.w3.join(', ') + '],\n};';
}

function runFit(a) {
  const all = readRows(a.in, a.from, a.to);
  if (!all.length) throw new Error('fit: 期間内のレースが無い');
  const names = a.names || null;
  const train = a.split ? all.filter((r) => r.d < a.split) : all;
  const test = a.split ? all.filter((r) => r.d >= a.split) : [];
  const dead = constantWithinRace(all);
  const out = { races: all.length, from: a.from, to: a.to, l2: L2_REG, dead };
  if (a.split) {
    if (!train.length || !test.length) throw new Error('fit: --split で分けた片方が空');
    const ft = fitConditionalLogit(train);
    out.holdout = {
      split: a.split, trainRaces: train.length, testRaces: test.length,
      weights: roundWeights(ft.beta, dead),
      trainLogLoss: ft.logLoss, testLogLoss: logLoss(test, ft.beta), testLogLossRounded: logLoss(test, roundWeights(ft.beta, dead)),
      testLogLossPriorOnly: logLoss(test, new Array(ft.beta.length).fill(0)),
    };
  }
  const fa = fitConditionalLogit(all);
  out.full = { weights: roundWeights(fa.beta, dead), beta: fa.beta, se: fa.se, logLoss: fa.logLoss, logLossRounded: logLoss(all, roundWeights(fa.beta, dead)) };
  if (names) out.names = names;
  // --save: 重みを {"weights":[…]} で書く（features --weights に渡せる形）。--split がある時は前半だけで当てはめた重み
  if (a.save) fs.writeFileSync(a.save, JSON.stringify({ weights: out.holdout ? out.holdout.weights : out.full.weights, fit: { from: a.from, to: a.split ? a.split : a.to, split: !!a.split } }) + '\n');
  return out;
}

// ---------- 特徴量を作る（アプリの実物を過去日に流す）----------

function datesInRange(from, to) {
  const out = [];
  const d = new Date(Date.UTC(+from.slice(0, 4), +from.slice(4, 6) - 1, +from.slice(6, 8)));
  const e = new Date(Date.UTC(+to.slice(0, 4), +to.slice(4, 6) - 1, +to.slice(6, 8)));
  for (; d <= e; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10).replace(/-/g, ''));
  return out;
}

// 期別成績を選手 DB に重ねる。アプリの起動時の読み込み (assets/app.js の _racerDbTask) と同じ写し方。
function mergeHandbook(racerDB, racers, ymd) {
  for (const rn in racers) {
    const r = racers[rn];
    if (!racerDB[rn]) racerDB[rn] = { courseStats: {}, courseStyle: {}, recentResults: [], lastUpdated: '' };
    racerDB[rn].name = r.name;
    racerDB[rn].classNum = r.classNum;
    if (r.courseStats) {
      if (!racerDB[rn].courseStats) racerDB[rn].courseStats = {};
      for (const c in r.courseStats) {
        const cs = r.courseStats[c];
        racerDB[rn].courseStats[c] = {
          races: cs.entries || 0,
          win: cs.wins || 0,
          top2: Math.round(((cs.entries || 0) * (cs.top2Rate || 0)) / 100),
          top3: Math.round((((cs.entries || 0) * (cs.top2Rate || 0)) / 100) * 1.3),
          avgST: cs.avgST || 0,
        };
      }
    }
    racerDB[rn].lastUpdated = ymd;
  }
}

// その日の結果 → 場ごと・コースごとの [出走, 1 着]
function stadiumCountsOfDay(results) {
  const by = {};
  for (const r of results) {
    for (const b of r.boats || []) {
      const c = b.racer_course_number;
      if (!(Number.isInteger(c) && c >= 1 && c <= 6)) continue;
      const sid = r.race_stadium_number;
      const t = ((by[sid] = by[sid] || {})[c] = by[sid][c] || [0, 0]);
      t[0]++;
      if (b.racer_place_number === 1) t[1]++;
    }
  }
  return by;
}

// 直前の日々の数を足して stadiumDB にする（scripts/aggregate_form.py と、アプリの読み込みと同じ形）
function stadiumDbFromWindow(stadiumDB, days) {
  const tot = {};
  for (const by of days) {
    for (const sid in by) {
      for (const c in by[sid]) {
        const t = ((tot[sid] = tot[sid] || {})[c] = tot[sid][c] || [0, 0]);
        t[0] += by[sid][c][0];
        t[1] += by[sid][c][1];
      }
    }
  }
  for (const sid in tot) {
    let total = 0;
    for (const c in tot[sid]) total += tot[sid][c][0];
    const totalRaces = Math.floor(total / 6) || 100;
    if (!stadiumDB[sid]) stadiumDB[sid] = { courseWinRate: {}, techniqueRate: {}, courseTechnique: {} };
    for (const c in tot[sid]) {
      if (tot[sid][c][0] <= 0) continue;
      const rate = Math.round((tot[sid][c][1] / tot[sid][c][0]) * 1e4) / 1e4;
      stadiumDB[sid].courseWinRate[c] = { races: totalRaces, win: Math.round(totalRaces * rate) };
    }
  }
}

// その日の結果を、直近の着順（新しい RECENT_KEEP 走。1〜6 着だけ）に足す
function pushRecentResults(racerDB, results) {
  for (const res of results) {
    for (const b of res.boats || []) {
      const p = b.racer_place_number, rn = b.racer_number;
      if (!rn || !Number.isInteger(p) || p < 1 || p > 6) continue;
      if (!racerDB[rn]) racerDB[rn] = { courseStats: {}, courseStyle: {}, recentResults: [], lastUpdated: '' };
      racerDB[rn].recentResults.push(p);
      if (racerDB[rn].recentResults.length > RECENT_KEEP) racerDB[rn].recentResults.shift();
    }
  }
}

function readJson(p) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (_) {
    return null;
  }
}

/**
 * a = { up, handbooks: [[使い始める日, racers]], from, to, out, weights?, order?, noPreviews? }。返り値: { days, races, rows, features }
 *   order = アプリの ORDER_MODEL と差し替える表（fit-order --save の order）。noOrder = ORDER_MODEL を外す（Plackett–Luce）。
 *   noPreviews = 展示・気象を渡さない（朝の予想）。betMethod = 設定の「買い目方式」（既定は 'prob'）。
 * makeCtx は scripts/tests/_vm_harness.js（assets/app.js を読み込む）。
 */
function runFeatures(a) {
  const quiet = { log() {}, warn() {}, error() {}, info() {}, debug() {} };
  const realConsole = globalThis.console;
  globalThis.console = quiet; // アプリの起動時の出力を止める
  let ctx;
  try {
    ctx = require(path.join(__dirname, 'tests', '_vm_harness.js')).makeCtx();
  } finally {
    globalThis.console = realConsole;
  }
  ctx.console = quiet;
  if (a.betMethod != null && BET_METHODS.indexOf(a.betMethod) < 0) throw new Error('--bet-method は ' + BET_METHODS.join(' / '));
  ctx.settings = { betCount3: 10, betCount2: 5, betCountAna: 3, betMethod: a.betMethod || 'prob', evMode: false, kpiMode: 'off' };
  ctx.racerDB = {};
  ctx.stadiumDB = {};
  ctx.stadiumMotorStats = {};
  ctx.stadiumExhibitionStats = {};
  ctx.pairwiseDB = {};
  ctx.oddsData = { odds: [] };
  ctx.resultData = {};
  if (a.weights) {
    if (!Array.isArray(a.weights) || a.weights.length !== ctx.L2_INIT_WEIGHTS.length) throw new Error('--weights の重みは ' + ctx.L2_INIT_WEIGHTS.length + ' 個');
    ctx.l2weights = a.weights.slice();
  }
  if (a.order && a.noOrder) throw new Error('--order と --no-order は一緒に使えない');
  if (a.order) {
    if (!isOrderModel(a.order, ctx.L2_INIT_WEIGHTS.length)) throw new Error('--order は ORDER_MODEL の形（表 6 × 6 が 3 つ、重み ' + ctx.L2_INIT_WEIGHTS.length + ' 個が 2 本）');
    ctx.ORDER_MODEL = JSON.parse(JSON.stringify(a.order));
  }
  if (a.noOrder) ctx.ORDER_MODEL = null;
  const handbooks = a.handbooks.slice().sort((x, y) => (x[0] < y[0] ? -1 : 1));
  const RealDate = Date;
  const window = [];
  const out = a.out ? fs.openSync(a.out, 'w') : null;
  const rows = [];
  let days = 0, races = 0;
  for (const ymd of datesInRange(a.from, a.to)) {
    const pj = readJson(path.join(a.up, 'programs', ymd + '.json'));
    const rj = readJson(path.join(a.up, 'results', ymd + '.json'));
    if (!pj || !rj) continue;
    const programs = pj.programs || [], results = rj.results || [];
    const vj = readJson(path.join(a.up, 'previews', ymd + '.json'));
    const previews = a.noPreviews ? [] : (vj && vj.previews) || [];
    days++;
    // その日の 23:00 JST に時計を合わせる（時刻に依る採点 = 潮など）
    const ms = RealDate.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8), 14, 0, 0);
    ctx.Date = class extends RealDate {
      constructor(...args) {
        if (args.length === 0) super(ms);
        else super(...args);
      }
      static now() {
        return ms;
      }
    };
    // 朝: その時点の期別成績（使い始める日が ymd 以前で、いちばん新しいもの）と、直前の場の成績
    const hb = handbooks.filter((h) => h[0] <= ymd).pop();
    if (hb) mergeHandbook(ctx.racerDB, hb[1], ymd);
    stadiumDbFromWindow(ctx.stadiumDB, window);
    ctx.programData = ctx.indexByStadiumRace({ programs: JSON.parse(JSON.stringify(programs)) }, 'programs') || {};
    ctx.previewData = previews.length ? ctx.indexPreviews({ previews: JSON.parse(JSON.stringify(previews)) }) || {} : {};
    for (const res of results) {
      const fin = (res.boats || []).filter((b) => b.racer_place_number === 1);
      if (fin.length !== 1) continue;
      const sid = res.race_stadium_number, rno = res.race_number;
      const prog = ctx.programData[sid] && ctx.programData[sid][rno];
      if (!prog || !Array.isArray(prog.boats) || prog.boats.length !== 6) continue;
      const bets = ctx.predictRace(sid, rno);
      if (!bets || !bets.marks || !bets.features6) continue;
      const inRace = new Set(bets.marks.map((m) => m.boat));
      const order = prog.boats.map((b) => b.racer_boat_number).filter((bn) => inRace.has(bn)); // features6 の並び（出走する艇・番組表の順）
      if (order.length !== bets.features6.length) continue;
      const by = {};
      bets.marks.forEach((m) => { by[m.boat] = m; });
      const o3 = (res.boats || []).filter((b) => b.racer_place_number >= 1 && b.racer_place_number <= 3)
        .sort((x, y) => x.racer_place_number - y.racer_place_number).map((b) => b.racer_boat_number);
      const tri = (bets.trifecta || []).map((t) => t.combo);
      const pay = ((res.payouts || {}).trifecta || [])[0];
      const exa = (bets.exacta || []).map((t) => t.combo);
      const payX = ((res.payouts || {}).exacta || [])[0];
      const row = {
        d: ymd, s: sid, r: rno, b: order, win: fin[0].racer_boat_number,
        f: bets.features6.map((f) => Array.from(f).map((x) => Math.round(x * 1e4) / 1e4)),
        // その時のアプリの最終の予想（eval が使う）: 確率・進入・判定・◎・3 連単の買い目に実際の結果があるか・払戻
        p: order.map((bn) => Math.round(by[bn].prob * 1e5) / 1e5), c: order.map((bn) => by[bn].course),
        t: bets.raceType, top: bets.marks[0].boat,
        tri: o3.length === 3 ? tri.indexOf(o3.join('-')) : -1, ntri: tri.length, tp: pay && o3.length === 3 ? pay.payout || pay.amount || null : null,
        // 1〜3 着の艇（fit-order が使う）と、2 連単の買い目
        o3,
        ex: o3.length >= 2 ? exa.indexOf(o3[0] + '-' + o3[1]) : -1, nex: exa.length, xp: payX && o3.length >= 2 ? payX.payout || payX.amount || null : null,
      };
      if (out != null) fs.writeSync(out, JSON.stringify(row) + '\n');
      else rows.push(row);
      races++;
    }
    // 夜: その日の結果を、翌日からの入力に足す（その日の予想には入れない）
    pushRecentResults(ctx.racerDB, results);
    window.push(stadiumCountsOfDay(results));
    while (window.length > STADIUM_WINDOW_DAYS) window.shift();
  }
  if (out != null) fs.closeSync(out);
  return { days, races, rows, features: Array.from(ctx.FEATURE_PIPELINE).map((f) => f.name), courseWinRate: [1, 2, 3, 4, 5, 6].map((c) => ctx.COURSE_WIN_RATE[c]) };
}

// ---------- CLI ----------

function parseArgs(argv) {
  const a = { cmd: argv[0], handbooks: [], from: '20000101', to: '20991231', split: null };
  for (let i = 1; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--up') a.up = argv[++i];
    else if (t === '--out') a.out = argv[++i];
    else if (t === '--in') a.in = argv[++i];
    else if (t === '--from') a.from = argv[++i];
    else if (t === '--to') a.to = argv[++i];
    else if (t === '--split') a.split = argv[++i];
    else if (t === '--weights') a.weightsFile = argv[++i];
    else if (t === '--order') a.orderFile = argv[++i];
    else if (t === '--no-previews') a.noPreviews = true;
    else if (t === '--no-order') a.noOrder = true;
    else if (t === '--bet-method') a.betMethod = argv[++i];
    else if (t === '--save') a.save = argv[++i];
    else if (t === '--handbook') {
      const v = argv[++i] || '';
      const k = v.indexOf(':');
      if (!/^\d{8}$/.test(v.slice(0, k))) throw new Error('--handbook は <YYYYMMDD>:<json>');
      a.handbooks.push([v.slice(0, k), v.slice(k + 1)]);
    } else throw new Error('知らない引数 ' + t);
  }
  return a;
}

function main(argv) {
  const a = parseArgs(argv);
  if (a.cmd === 'features') {
    if (!a.up || !a.out) throw new Error('features: --up と --out が要る');
    a.handbooks = a.handbooks.map(([ymd, file]) => {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!j.racers) throw new Error(file + ' に racers が無い');
      return [ymd, j.racers];
    });
    if (a.weightsFile) a.weights = JSON.parse(fs.readFileSync(a.weightsFile, 'utf8')).weights;
    if (a.orderFile) a.order = JSON.parse(fs.readFileSync(a.orderFile, 'utf8')).order;
    const r = runFeatures(a);
    console.log('days ' + r.days + ' / races ' + r.races + ' / 特徴量 ' + r.features.length + ' 個 → ' + a.out);
    fs.writeFileSync(a.out + '.names.json', JSON.stringify(r.features));
    return r;
  }
  if (a.cmd === 'fit') {
    if (!a.in) throw new Error('fit: --in が要る');
    const namesFile = a.in + '.names.json';
    if (fs.existsSync(namesFile)) a.names = JSON.parse(fs.readFileSync(namesFile, 'utf8'));
    const r = runFit(a);
    console.log('6 艇のレース ' + r.races + '（' + r.from + '〜' + r.to + '）');
    if (r.holdout) {
      const h = r.holdout;
      console.log('前半 ' + h.trainRaces + ' レースで当てはめ → 後半 ' + h.testRaces + ' レース（' + h.split + '〜）の logloss ' + h.testLogLoss.toFixed(4)
        + '（丸めて ' + h.testLogLossRounded.toFixed(4) + '。重みなし = コースの事前分布だけ ' + h.testLogLossPriorOnly.toFixed(4) + '）');
    }
    console.log('全期間の当てはめ: logloss ' + r.full.logLoss.toFixed(4) + '（丸めて ' + r.full.logLossRounded.toFixed(4) + '）');
    r.full.beta.forEach((b, k) => {
      console.log('  ' + String(k).padStart(2) + ' ' + ((r.names && r.names[k]) || '').padEnd(18) + ' ' + (b >= 0 ? '+' : '') + b.toFixed(3) + ' ± ' + r.full.se[k].toFixed(3)
        + (r.dead.includes(k) ? '  （レース内で差が付かない → 0）' : ''));
    });
    console.log('L2_INIT_WEIGHTS = [' + r.full.weights.join(',') + ']');
    return r;
  }
  if (a.cmd === 'eval') {
    if (!a.in) throw new Error('eval: --in が要る');
    const r = evalRows(a.in, a.from, a.to);
    console.log('6 艇のレース ' + r.races + '（' + r.from + '〜' + r.to + '）');
    console.log('最終の予想: logloss ' + r.logLoss.toFixed(4) + ' / ◎ の 1 着率 ' + (100 * r.topHit).toFixed(1) + '% / 1 コースの艇: 予想 '
      + r.course1.predicted.toFixed(3) + '・実際 ' + r.course1.actual.toFixed(3));
    if (r.trifecta) console.log('3 連単（アプリの買い目・1 レース ' + r.trifecta.pointsPerRace.toFixed(1) + ' 点）: 的中 ' + (100 * r.trifecta.hitRate).toFixed(1) + '% / 回収 ' + r.trifecta.roi.toFixed(3));
    if (r.exacta) console.log('2 連単（アプリの買い目・1 レース ' + r.exacta.pointsPerRace.toFixed(1) + ' 点）: 的中 ' + (100 * r.exacta.hitRate).toFixed(1) + '% / 回収 ' + r.exacta.roi.toFixed(3));
    console.log('判定: ' + Object.entries(r.raceTypes).map(([k, v]) => k + ' ' + (100 * v).toFixed(1) + '%').join(' / '));
    return r;
  }
  if (a.cmd === 'fit-order') {
    if (!a.in) throw new Error('fit-order: --in が要る');
    const namesFile = a.in + '.names.json';
    if (fs.existsSync(namesFile)) a.names = JSON.parse(fs.readFileSync(namesFile, 'utf8'));
    const r = runFitOrder(a);
    const f4 = (v) => (v == null ? '—' : v.toFixed(4));
    console.log('着順の付いた 6 艇のレース ' + r.races + '（' + r.from + '〜' + r.to + '）');
    if (r.holdout) {
      const h = r.holdout;
      console.log('前半 ' + h.trainRaces + ' レースで当てはめ → 後半 ' + h.testRaces + ' レース（' + h.split + '〜）。実際の艇に付けた確率の −log の平均:');
      console.log('  2 着: ' + f4(h.second.model) + '（丸めて ' + f4(h.second.rounded) + '。今の計算 = Plackett–Luce は ' + f4(h.second.pl) + '）');
      console.log('  3 着: ' + f4(h.third.model) + '（丸めて ' + f4(h.third.rounded) + '。今の計算は ' + f4(h.third.pl) + '）');
    }
    const fl = r.full;
    console.log('全期間の当てはめ: 2 着 ' + f4(fl.second.model) + '（丸めて ' + f4(fl.second.rounded) + '・今の計算 ' + f4(fl.second.pl) + '） / 3 着 '
      + f4(fl.third.model) + '（丸めて ' + f4(fl.third.rounded) + '・今の計算 ' + f4(fl.third.pl) + '）');
    fl.model.w2.forEach((w, k) => {
      console.log('  ' + String(k).padStart(2) + ' ' + ((r.names && r.names[k]) || '').padEnd(18) + ' 2 着 ' + (w >= 0 ? '+' : '') + w.toFixed(2) + ' ± ' + fl.se2[k].toFixed(2)
        + '   3 着 ' + (fl.model.w3[k] >= 0 ? '+' : '') + fl.model.w3[k].toFixed(2) + ' ± ' + fl.se3[k].toFixed(2));
    });
    console.log(formatOrderModel(fl.model));
    return r;
  }
  throw new Error('usage: node scripts/fit_l2_weights.mjs features|fit|eval|fit-order …（ファイルの先頭の説明を参照）');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
    setTimeout(() => process.exit(0), 100); // アプリのタイマーが残るので、明示して終える
  } catch (e) {
    console.error(e && e.message ? e.message : e);
    process.exit(2);
  }
}

export {
  COURSE_WIN_RATE, L2_REG, ORDER_REG, BET_METHODS, STADIUM_WINDOW_DAYS, RECENT_KEEP,
  solve, softmax, fitConditionalLogit, logLoss, constantWithinRace, roundWeights, toRace, readRows, runFit, evalRows,
  toOrderRaces, readOrderRows, orderModelFrom, orderBetas, runFitOrder, isOrderModel, formatOrderModel,
  datesInRange, mergeHandbook, stadiumCountsOfDay, stadiumDbFromWindow, pushRecentResults, runFeatures, parseArgs, main,
};
