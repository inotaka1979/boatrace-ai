#!/usr/bin/env node
/**
 * 予想の重み（src/analysis/l2_weights.js = 1 着の重み L2_INIT_WEIGHTS と、2 着・3 着の計算 ORDER_MODEL）を、
 * 過去のレースで当てはめる（2026-11-30。2026-12-01 に、コースごと・「展示あり / 朝」ごとの重みへ作り直した）。
 *
 * 手順（くわしくは docs/BACKTEST.md「全データの集計 (form)」）:
 *   0) 集計の始めの状態を作る — 記録を始める日の前の日までの、選手・モーター・場の成績の集計
 *        node scripts/build_form.mjs --bootstrap --up <dir> --to 20171231 --out <state.json>
 *   1) 記録を作る — アプリの実物 (predictRace → getL2Base) を、本番と同じ入力で過去日に流す。展示あり と 朝（展示・気象なし）の 2 回
 *        node scripts/fit_l2_weights.mjs features --up <dir> --handbook 20180501:<fan1804 の json> … \
 *             --form <state.json> --from 20180101 --to 20261129 --out <full.jsonl> --bin <full.f32>
 *        node scripts/fit_l2_weights.mjs features …（同じ）… --no-previews --out <morning.jsonl> --bin <morning.f32>
 *      記録 (.jsonl) = 1 レース 1 行（日付・艇・1〜3 着・その時のアプリの確率と買い目の当たり外れ）、
 *      特徴量 (.f32) = 1 レース 6 艇 × L2_NB 個の Float32（記録と同じ順）。.f32 の名前は、記録の .jsonl を .f32 に替えたもの。
 *      長い期間は、いくつかに分けて流せる（--form に、その区間の始めの状態を渡す。--form-out で終わりの状態を書ける）。
 *   2) 当てはめる — 条件付きロジット（レースごとの softmax）を、コースごとの重みで。1 着・2 着・3 着 × 展示あり・朝 の 6 回
 *        node scripts/fit_l2_weights.mjs fit-model --in <full.jsonl>[,<次の区間>…] --in-morning <morning.jsonl>[,…] \
 *             --from 20180101 --to 20261129 --half-life-years 3 --t2-half-life-years 1 --save <model.json>
 *      --half-life-years <年> = 新しいレースを重く当てはめる（重み = 0.5^(いちばん新しいレースからの日数 ÷ (365 × 年))。
 *      付けなければ、どのレースも同じ重み）。アプリに入っている重みは 3 年（2026-12-03。場ごとの傾向は年で動くので）。
 *      --t2-half-life-years <年> = 2 着の重みを当てはめた後、重みを固めたまま、2 着の表（1 着のコース × 自分のコース）と
 *      定数項だけを、この半減期で当てはめ直す（refitTables。2026-12-04。2 着の並びの傾向は、重みより速く動くので）。
 *   3) アプリのソースにする
 *        node scripts/fit_l2_weights.mjs emit --model <model.json> --out src/analysis/l2_weights.js
 *        （そのあと npx prettier --write src/analysis/l2_weights.js → ビルド）
 *   4) 確かめる — 1) の記録には、その時のアプリの最終の確率・印・3 連単と 2 連単の買い目も入っている。期間を切って集計する
 *        node scripts/fit_l2_weights.mjs eval --in <full.jsonl> --from 20251201 --to 20261130
 *      前半だけで当てはめた重みを後半で確かめる時は、2) を前半の期間で行い、1) を --model <model.json> で流し直す
 *      （アプリの重みと 2 着・3 着の表だけを差し替える。買い目はアプリの実物が作る）。
 *      --no-order は 2 着・3 着の計算を使わない（Plackett–Luce）。--bet-method prob|formation|box|auto は買い目方式（既定は prob）。
 *      --form-lag <日数> は、集計 (formDB) を何日か遅らせて流す（本番で毎晩の更新が遅れた時の影響を測る）。
 *      --dist <file.f32> は、1 レースごとに 3 連単 120 組の確率（アプリの buildTrifectaProbDist。並びは TRIFECTA_ORDER）を
 *      Float32 で書く（記録と同じ順）。買い方ごとの的中率・回収率の比べ (scripts/bet_compare.py) の入力。
 *
 * 入力:
 *   <dir> = 上流 (openapi) の過去日のファイルを置いた所。<dir>/{programs,previews,results}/YYYYMMDD.json
 *     （https://boatraceopenapi.github.io/{programs,previews,results}/v2/YYYY/YYYYMMDD.json を 1 日 1 件ずつ保存したもの）
 *   --handbook <使い始める日>:<json> = その日から使う期別成績（data/db/racerDB.json と同じ形 = scripts/build_db.py の出力）。
 *     **集計期間が、使い始める日より前に終わっているものだけ**を渡す（未来の成績を特徴量に混ぜない）。
 *     例: fan2604 = 集計 2025-11-01〜2026-04-30 → 2026-05-01 から / fan2610 = 集計 2026-05-01〜10-31 → 2026-11-01 から。
 *
 * 特徴量を作る時の状態（= その日の朝に、アプリが持っているもの）:
 *   - 選手・モーター・場の成績の集計 (formDB): 前の日までの結果（scripts/form_update.js。本番は scripts/build_form.mjs が毎晩進める）
 *   - 選手 DB: その時点の期別成績を、アプリの起動時の読み込み (assets/app.js の _racerDbTask) と同じ写し方で重ねる
 *   - 直近の着順 (recentResults): 前の日までの結果の、新しい 20 走（data/db/racerDB.json が毎朝配るものと同じ）
 *   - 場のコース別 1 着率: 直前 45 日の結果から（data/db/stadiumDB.json = scripts/aggregate_form.py と同じ数え方）
 *   - 展示・気象: 上流の過去日の previews（--no-previews の時は渡さない）
 *   端末で積む値（対戦成績など）は入れない。その日の結果は、その日の予想に入れない（夜に足す）。
 *
 * 当てはめの式（アプリの l2Predict と、買い目の計算 buildTrifectaProbDist と同じ。c = 予想に使うコース、x = 項目 L2_NB 個）:
 *   P(1 着 = i)                      = softmax_i( log(コースの事前分布[c_i]) + b[c_i] + W[c_i]・x_i )
 *   P(2 着 = j | 1 着 = i)           = softmax_{j≠i}( t2[c_i][c_j] + b2[c_j] + W2[c_j]・x_j )
 *   P(3 着 = k | 1 着 = i・2 着 = j) = softmax_{k≠i,j}( t3a[c_i][c_k] + t3b[c_j][c_k] + b3[c_k] + W3[c_k]・x_k )
 *   重みは「展示あり」と「朝」で別（朝の項目には、展示・気象の値が入らない）。定数項 b は、いつも 1 の項目 'one' の重みに入れる。
 *   解き方と正則化は scripts/clogit_bc.mjs（λ = 3e-5。項目をコースごとにそろえた後の重みに掛かる。そのコースで動く行が
 *   0.2% に満たない「まれな印」には、重みを付けない。レースごとの重みは、損失・そろえ方・まれな印の数え方に掛かる）。
 */

'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { fitByCourse } from './clogit_bc.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

const COURSE_WIN_RATE = [0.55, 0.14, 0.12, 0.11, 0.06, 0.02]; // assets/app.js の COURSE_WIN_RATE（テストで同じ値か確かめる）
const BET_METHODS = ['prob', 'formation', 'box', 'auto']; // features --bet-method（アプリの設定「買い目方式」。EV は使わない）
const STADIUM_WINDOW_DAYS = 45;
const RECENT_KEEP = 20;
// 3 連単の 120 組の並び（features --dist の 1 レースぶんの並び。1-2-3, 1-2-4, …, 6-5-4）
const TRIFECTA_ORDER = [];
for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) for (let c = 1; c <= 6; c++) if (a !== b && a !== c && b !== c) TRIFECTA_ORDER.push(a + '-' + b + '-' + c);

// 記録（features の出力）から、アプリの最終の予想の成績を集計する
function evalRows(file, from, to) {
  let n = 0, ll = 0, top = 0, c1n = 0, c1p = 0, c1y = 0, triN = 0, triBets = 0, triHit = 0, triPay = 0;
  let exaN = 0, exaBets = 0, exaHit = 0, exaPay = 0;
  const types = {};
  eachLine(file, (line) => {
    const r = JSON.parse(line);
    if (r.d < from || r.d > to || r.b.length !== 6 || !Array.isArray(r.p)) return;
    const wi = r.b.indexOf(r.win);
    if (wi < 0) return;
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
  });
  if (!n) throw new Error('eval: 期間内のレースが無い');
  return {
    races: n, from, to, logLoss: ll / n, topHit: top / n,
    course1: { predicted: c1p / c1n, actual: c1y / c1n },
    trifecta: triN ? { races: triN, pointsPerRace: triBets / triN, hitRate: triHit / triN, roi: triPay / (triBets * 100) } : null,
    exacta: exaN ? { races: exaN, pointsPerRace: exaBets / exaN, hitRate: exaHit / exaN, roi: exaPay / (exaBets * 100) } : null,
    raceTypes: Object.fromEntries(Object.entries(types).map(([k, v]) => [k, v / n])),
  };
}

// ---------- 重みと 2 着・3 着の表の形 ----------

function isOrderModel(m, K) {
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  const tab = (t) => Array.isArray(t) && t.length === 6 && t.every((row) => Array.isArray(row) && row.length === 6 && row.every(num));
  // 表は [組（0 = 展示あり・1 = 朝）][前の着のコース][自分のコース]
  const tabs = (t) => Array.isArray(t) && t.length === 2 && t.every(tab);
  return !!m && tabs(m.t2) && tabs(m.t3a) && tabs(m.t3b) && Array.isArray(m.w2) && Array.isArray(m.w3)
    && m.w2.length === K && m.w3.length === K && m.w2.every(num) && m.w3.every(num);
}

// 重みと 2 着・3 着の表を、アプリのソース（src/analysis/l2_weights.js）の形にする。model = { weights, order, head, nb, info }
function emitWeightsModule(model) {
  const num = (v) => {
    const r = Math.round(v * 1000) / 1000;
    return Object.is(r, -0) ? '0' : String(r);
  };
  const arr = (a) => '[' + a.map(num).join(', ') + ']';
  const tab = (t) => '[' + t.map((g) => '[' + g.map(arr).join(', ') + ']').join(', ') + ']';
  const info = model.info || {};
  return [
    '// 自動生成: scripts/fit_l2_weights.mjs emit。手で直さない（当てはめ直したら、この道具で作り直す）。',
    '//',
    '// L2 の重み（1 着）と、2 着・3 着の計算の重みと表。並びは src/utils/features.js の特徴量と同じ:',
    '//   先頭 ' + model.head + ' 個 + 12 組（展示あり × コース 1〜6、朝 × コース 1〜6）× ' + model.nb + ' 項目 = ' + model.weights.length + ' 個。',
    '// 当てはめ: ' + (info.period || '') + (info.races ? '（展示あり ' + info.races[0] + '・朝 ' + info.races[1] + ' レース）' : '') + '。'
      + (info.halfLifeYears ? '新しいレースを重く（半減期 ' + info.halfLifeYears + ' 年）。' : '')
      + (info.t2HalfLifeYears ? '2 着の表と定数項は、重みを固めて、もっと新しいレースに寄せて当てはめ直した（半減期 ' + info.t2HalfLifeYears + ' 年）。' : ''),
    '//   式と検証は docs/BACKTEST.md「全データの集計 (form)」。',
    '//',
    '// assets/app.js の L2_INIT_WEIGHTS（起動時は空の配列）に値を入れ、ORDER_MODEL（src/analysis/bet_generation.js が読む）を置く。',
    '',
    "'use strict';",
    '',
    'var L2_WEIGHTS = ' + arr(model.weights) + ';',
    'var ORDER_MODEL = {',
    '  t2: ' + tab(model.order.t2) + ',',
    '  t3a: ' + tab(model.order.t3a) + ',',
    '  t3b: ' + tab(model.order.t3b) + ',',
    '  w2: ' + arr(model.order.w2) + ',',
    '  w3: ' + arr(model.order.w3) + ',',
    '};',
    '',
    '(function () {',
    '  var t = globalThis.L2_INIT_WEIGHTS;',
    '  if (Array.isArray(t)) {',
    '    // 同じ配列に入れる（assets/app.js の l2weights は、この配列を指している）',
    '    t.length = 0;',
    '    for (var i = 0; i < L2_WEIGHTS.length; i++) t.push(L2_WEIGHTS[i]);',
    '  } else {',
    '    globalThis.L2_INIT_WEIGHTS = L2_WEIGHTS;',
    '  }',
    '  globalThis.ORDER_MODEL = ORDER_MODEL;',
    '})();',
    '',
  ].join('\n');
}

// ---------- 当てはめ（1 着・2 着・3 着。コースごとの重み。scripts/clogit_bc.mjs）----------

const FIT_L2 = 3e-5; // 正則化（項目をそろえた後の重みと、表に掛かる）

// 1 行ずつ読む（記録は数百 MB になるので、まるごと文字列にしない）
function eachLine(file, fn) {
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(1 << 20);
  let rest = '';
  for (;;) {
    const n = fs.readSync(fd, buf, 0, buf.length, null);
    if (n <= 0) break;
    const parts = (rest + buf.toString('utf8', 0, n)).split('\n');
    rest = parts.pop();
    for (const line of parts) if (line) fn(line);
  }
  if (rest) fn(rest);
  fs.closeSync(fd);
}

/**
 * 記録 (features の --out) と特徴量 (--bin) を読む。files = 記録のファイル（時期の順。同じレースが 2 度出たら、先のファイルの
 * 行を使う = 後のファイルの頭は、状態が温まっていない）。特徴量は <記録の名前の .jsonl を .f32 に替えたもの>。
 *   mode = 0（展示あり）/ 1（朝）。使うのは: from〜to・6 艇・1 着あり・その組・コース (fc) が 1〜6 の重なりなし・集計あり (fo)。
 *   戻り値: { n, NB, names, X: Float32Array(n*6*NB), c: Uint8Array(n*6)（コース 0〜5）, win / sec / thi: Int32Array(n)（艇の位置。無ければ −1）, d: [日付] }
 */
function readModelRows(files, mode, from, to) {
  const names = JSON.parse(fs.readFileSync(files[0] + '.names.json', 'utf8'));
  const NB = names.length, RW = 6 * NB;
  let cap = 0;
  for (const f of files) cap += Math.floor(fs.statSync(f.replace(/\.jsonl$/, '.f32')).size / (RW * 4));
  const X = new Float32Array(cap * RW), c = new Uint8Array(cap * 6);
  const win = new Int32Array(cap), sec = new Int32Array(cap), thi = new Int32Array(cap), d = [];
  const seen = new Set();
  let n = 0;
  for (const f of files) {
    const fd = fs.openSync(f.replace(/\.jsonl$/, '.f32'), 'r');
    const row = Buffer.alloc(RW * 4);
    let i = -1;
    eachLine(f, (line) => {
      i++;
      const r = JSON.parse(line);
      if (r.d < from || r.d > to || r.b.length !== 6 || r.m !== mode || !r.fo) return;
      const key = r.d + '_' + r.s + '_' + r.r;
      if (seen.has(key)) return;
      const w = r.b.indexOf(r.win);
      const fc = r.fc || [];
      if (w < 0 || fc.length !== 6 || fc.slice().sort().join('') !== '123456') return;
      seen.add(key);
      fs.readSync(fd, row, 0, RW * 4, i * RW * 4);
      X.set(new Float32Array(row.buffer, row.byteOffset, RW), n * RW);
      for (let k = 0; k < 6; k++) c[n * 6 + k] = fc[k] - 1;
      const o3 = r.o3 || [];
      win[n] = w;
      sec[n] = o3.length >= 2 ? r.b.indexOf(o3[1]) : -1;
      thi[n] = o3.length >= 3 ? r.b.indexOf(o3[2]) : -1;
      d.push(r.d);
      n++;
    });
    fs.closeSync(fd);
  }
  return { n, NB, names, X: X.subarray(0, n * RW), c: c.subarray(0, n * 6), win: win.subarray(0, n), sec: sec.subarray(0, n), thi: thi.subarray(0, n), d };
}

// 'YYYYMMDD' → 1970-01-01 からの日数
function dayNumber(ymd) {
  const t = String(ymd);
  if (!/^\d{8}$/.test(t)) throw new Error('日付は YYYYMMDD: ' + ymd);
  return Math.round(Date.UTC(+t.slice(0, 4), +t.slice(4, 6) - 1, +t.slice(6, 8)) / 86400000);
}

/**
 * 新しいレースを重くする重み。dates = レースの日付（'YYYYMMDD'）、halfLifeYears = 半減期（年。365 日 = 1 年）。
 *   重み = 0.5^((いちばん新しい日 − その日) ÷ (365 × 半減期))。いちばん新しい日のレースが 1。
 */
function recencyWeights(dates, halfLifeYears) {
  if (!(Number.isFinite(halfLifeYears) && halfLifeYears > 0)) throw new Error('半減期（年）は正の数: ' + halfLifeYears);
  const days = dates.map(dayNumber);
  let last = -Infinity;
  for (const d of days) if (d > last) last = d;
  const w = new Float64Array(days.length);
  for (let i = 0; i < days.length; i++) w[i] = Math.pow(0.5, (last - days[i]) / (365 * halfLifeYears));
  return w;
}

/**
 * 当てはめのデータを作る（clogit_bc.mjs の fitByCourse に渡す形）。rows = readModelRows の戻り値、keep(i) = 使うレースか。
 *   rows.w（レースごとの重み。Float64Array(rows.n)）があれば、使うレースの分を w に入れる。
 *   idx = 使うレースの、rows の中の番号（同じ順）。
 *   stage 1: 6 艇から 1 着（オフセット = コースの事前分布）
 *   stage 2: 1 着の艇を除いた 5 艇から 2 着。表 = (1 着のコース, 自分のコース)
 *   stage 3: 1・2 着の艇を除いた 4 艇から 3 着。表 = (1 着のコース, 自分のコース) と (2 着のコース, 自分のコース)
 */
function stageData(rows, stage, keep) {
  const NB = rows.NB, A = stage === 1 ? 6 : stage === 2 ? 5 : 4;
  const idx = [];
  for (let i = 0; i < rows.n; i++) {
    if (keep && !keep(i)) continue;
    if (stage >= 2 && (rows.sec[i] < 0 || rows.sec[i] === rows.win[i])) continue;
    if (stage === 3 && (rows.thi[i] < 0 || rows.thi[i] === rows.win[i] || rows.thi[i] === rows.sec[i])) continue;
    idx.push(i);
  }
  const n = idx.length;
  const X = new Float32Array(n * A * NB), c = new Uint8Array(n * A), y = new Int32Array(n);
  const off = stage === 1 ? new Float32Array(n * A) : null;
  const tabs = stage === 1 ? [] : stage === 2 ? [new Int32Array(n * A)] : [new Int32Array(n * A), new Int32Array(n * A)];
  const wt = rows.w ? new Float64Array(n) : null;
  for (let q = 0; q < n; q++) {
    const i = idx[q], w = rows.win[i], s2 = rows.sec[i], t3 = rows.thi[i];
    if (wt) wt[q] = rows.w[i];
    let a = 0;
    for (let b = 0; b < 6; b++) {
      if (stage >= 2 && b === w) continue;
      if (stage === 3 && b === s2) continue;
      const r = q * A + a, cc = rows.c[i * 6 + b];
      X.set(rows.X.subarray((i * 6 + b) * NB, (i * 6 + b + 1) * NB), r * NB);
      c[r] = cc;
      if (off) off[r] = Math.log(COURSE_WIN_RATE[cc]);
      if (stage >= 2) tabs[0][r] = rows.c[i * 6 + w] * 6 + cc;
      if (stage === 3) tabs[1][r] = rows.c[i * 6 + s2] * 6 + cc;
      if ((stage === 1 && b === w) || (stage === 2 && b === s2) || (stage === 3 && b === t3)) y[q] = a;
      a++;
    }
  }
  return { n, A, K: NB, X, c, y, off, tabs, tabSize: 36, w: wt, idx: Int32Array.from(idx) };
}

/**
 * 重み (W・x) を固めたまま、表と定数項だけを当てはめ直す（2026-12-04）。fit = data で当てはめた fitByCourse の戻り値、
 *   w = レースごとの重み（data のレースの順）。戻り値 = fit と同じ形（W はそのまま・bias は足した値・T は当てはめ直した表）+ refit = { loss, iters, converged }。
 *   使い道: 2 着の表（1 着のコース × 自分のコース）は年で動く（2 コースが勝った時に 1 コースが 2 着: 2018〜24 年 46.5% →
 *   2025〜26 年 44.4%）。重みも含めて新しい年に寄せると、使えるレースが減って直近の当たりが悪くなる。表と定数項（42 個）だけなら足りる。
 */
function refitTables(fit, data, w, { l2 = FIT_L2, maxIter = 800 } = {}) {
  const { n, A, K, X, c } = data;
  const off = new Float64Array(n * A);
  for (let r = 0; r < n * A; r++) {
    const cc = c[r], W = fit.W[cc], o = r * K;
    let s = fit.bias[cc] + (data.off ? data.off[r] : 0);
    for (let k = 0; k < K; k++) s += W[k] * X[o + k];
    off[r] = s;
  }
  const f2 = fitByCourse({ n, A, K: 0, X: new Float32Array(0), c, y: data.y, off, tabs: data.tabs, tabSize: data.tabSize, w }, { l2, maxIter });
  return Object.assign({}, fit, {
    bias: fit.bias.map((b, cc) => b + f2.bias[cc]),
    T: f2.T,
    refit: { loss: f2.loss, iters: f2.iters, converged: f2.converged },
  });
}

// コースごとの重み + 定数項 → アプリの並びの 1 組ぶん（定数項は、いつも 1 の項目 'one' の重みに入れる）
function blockWeights(fit, names) {
  const one = names.indexOf('one');
  if (one < 0) throw new Error("項目に 'one'（いつも 1）が無い");
  return fit.W.map((w, cc) => {
    const out = w.slice();
    out[one] += fit.bias[cc];
    return out;
  });
}

/**
 * 1 着・2 着・3 着を、展示あり / 朝 のそれぞれで当てはめて、アプリの並びにする。
 *   a = { files: [展示ありの記録…], filesMorning: [朝の記録…], from, to, head（先頭の数 = アプリの L2_HEAD）, log,
 *         halfLifeYears（新しいレースを重くする半減期。無ければ、どのレースも同じ重み）,
 *         t2HalfLifeYears（2 着の表と定数項だけを、この半減期で当てはめ直す = refitTables。無ければ、当てはめ直さない）}
 *   戻り値 = { names, head, nb, dim, weights, order: { t2, t3a, t3b, w2, w3 }, info }
 */
function runFitModel(a) {
  const log = a.log || (() => {});
  const HEAD = a.head == null ? 4 : a.head;
  const per = [];
  for (const [mode, files] of [[0, a.files], [1, a.filesMorning]]) {
    const rows = readModelRows(files, mode, a.from, a.to);
    if (!rows.n) throw new Error('fit-model: ' + (mode ? '朝' : '展示あり') + 'のレースが無い');
    log((mode ? '朝（展示なし）' : '展示あり') + ': ' + rows.n + ' レース / 項目 ' + rows.NB);
    if (a.halfLifeYears != null) {
      rows.w = recencyWeights(rows.d, a.halfLifeYears);
      let lo = Infinity, sum = 0, sq = 0;
      for (let i = 0; i < rows.n; i++) {
        if (rows.w[i] < lo) lo = rows.w[i];
        sum += rows.w[i];
        sq += rows.w[i] * rows.w[i];
      }
      log('  新しいレースを重く（半減期 ' + a.halfLifeYears + ' 年）: いちばん古いレースの重み ' + lo.toFixed(3) + '・同じ重みに直すと ' + Math.round((sum * sum) / sq) + ' レース分');
    }
    const fits = [];
    for (const stage of [1, 2, 3]) {
      const t0 = Date.now();
      const data = stageData(rows, stage, a.keep);
      let fit = fitByCourse(data, { l2: FIT_L2, maxIter: a.maxIter || 1500 });
      log('  ' + stage + ' 着: 損失 ' + fit.loss.toFixed(4) + '（' + fit.iters + ' 回' + (fit.converged ? '' : '・収束していない') + '・' + Math.round((Date.now() - t0) / 1000) + ' 秒）');
      if (stage === 2 && a.t2HalfLifeYears != null) {
        const wAll = recencyWeights(rows.d, a.t2HalfLifeYears);
        fit = refitTables(fit, data, Float64Array.from(data.idx, (i) => wAll[i]), { maxIter: a.maxIter || 800 });
        const rf = fit.refit;
        log('     表と定数項を当てはめ直した（半減期 ' + a.t2HalfLifeYears + ' 年）: 損失 ' + rf.loss.toFixed(4) + '（' + rf.iters + ' 回' + (rf.converged ? '' : '・収束していない') + '）');
      }
      // まれな印として重みを 0 にした所（項目ごとに、コースの番号を並べる）
      const byName = {};
      for (const [cc, k] of fit.rare) (byName[rows.names[k]] = byName[rows.names[k]] || []).push(cc + 1);
      const rareText = Object.keys(byName).map((nm) => nm + '（コース ' + byName[nm].join('・') + '）').join(' / ');
      if (rareText) log('     まれな印（重み 0）: ' + rareText);
      fits.push(fit);
    }
    per.push({ rows: rows.n, names: rows.names, NB: rows.NB, fits });
  }
  const NB = per[0].NB, names = per[0].names;
  if (per[1].NB !== NB) throw new Error('fit-model: 展示ありと朝で、項目の数が違う');
  const DIM = HEAD + 12 * NB;
  const flat = (st) => {
    const w = new Array(DIM).fill(0);
    per.forEach((p, mi) => {
      blockWeights(p.fits[st], names).forEach((bw, cc) => {
        for (let k = 0; k < NB; k++) w[HEAD + (mi * 6 + cc) * NB + k] = bw[k];
      });
    });
    return w;
  };
  const tab = (st, t) => per.map((p) => {
    const T = p.fits[st].T[t];
    return [0, 1, 2, 3, 4, 5].map((i) => T.slice(i * 6, i * 6 + 6));
  });
  return {
    names, head: HEAD, nb: NB, dim: DIM,
    weights: flat(0),
    order: { t2: tab(1, 0), t3a: tab(2, 0), t3b: tab(2, 1), w2: flat(1), w3: flat(2) },
    info: {
      period: a.from + '〜' + a.to, races: per.map((p) => p.rows), loss: per.map((p) => p.fits.map((f) => f.loss)),
      halfLifeYears: a.halfLifeYears != null ? a.halfLifeYears : null,
      t2HalfLifeYears: a.t2HalfLifeYears != null ? a.t2HalfLifeYears : null,
      // まれな印として重みを 0 にした所: [組（0 = 展示あり・1 = 朝）][着（0 = 1 着…）] = [[コース 0〜5, 項目の名前]]
      rare: per.map((p) => p.fits.map((f) => f.rare.map(([cc, k]) => [cc, names[k]]))),
    },
  };
}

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
 *   warm = from より前の日の結果（[[結果の行…], …] 古い日から）。直近の着順と場のコース別 1 着率だけを温める（集計は a.form）。
 *     1 日ずつ流す scripts/lab_recent.mjs が使う（2026-12-24）。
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
  // 2026-12-01: 選手・モーター・場の成績の集計 (form)。a.form = 始める日の前の日までの集計（無ければ空から）。
  //   毎晩、その日の結果を足す（scripts/form_update.js。アプリの本番では scripts/build_form.mjs が同じ関数で進める）。
  const FU = require(path.join(__dirname, 'form_update.js'));
  ctx.formDB = a.form ? JSON.parse(JSON.stringify(a.form)) : FU.formNew();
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
  for (const results of a.warm || []) {
    pushRecentResults(ctx.racerDB, results);
    window.push(stadiumCountsOfDay(results));
    while (window.length > STADIUM_WINDOW_DAYS) window.shift();
  }
  const out = a.out ? fs.openSync(a.out, 'w') : null;
  const bin = a.bin ? fs.openSync(a.bin, 'w') : null;
  // --dist: 3 連単の確率の全体（アプリの buildTrifectaProbDist。120 組 = TRIFECTA_ORDER の順）。買い方の比べ (scripts/bet_compare.py) が使う
  const dist = a.dist ? fs.openSync(a.dist, 'w') : null;
  const distBuf = new Float32Array(TRIFECTA_ORDER.length);
  const NB = ctx.L2_NB;
  const formQueue = [];
  const binBuf = new Float32Array(6 * NB);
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
      if (!bets || !bets.marks || !bets.l2base) continue;
      const inRace = new Set(bets.marks.map((m) => m.boat));
      const order = prog.boats.map((b) => b.racer_boat_number).filter((bn) => inRace.has(bn)); // features6 の並び（出走する艇・番組表の順）
      if (order.length !== bets.l2base.length) continue;
      const by = {};
      bets.marks.forEach((m) => { by[m.boat] = m; });
      const o3 = (res.boats || []).filter((b) => b.racer_place_number >= 1 && b.racer_place_number <= 3)
        .sort((x, y) => x.racer_place_number - y.racer_place_number).map((b) => b.racer_boat_number);
      const tri = (bets.trifecta || []).map((t) => t.combo);
      const pay = ((res.payouts || {}).trifecta || [])[0];
      const exa = (bets.exacta || []).map((t) => t.combo);
      const payX = ((res.payouts || {}).exacta || [])[0];
      // 特徴量: 1 艇ぶんは L2_DIM 個（その艇の組の所だけに値）。記録には、その組の項目（L2_NB 個）と、組（m = 0 展示あり / 1 朝）を残す。
      const bases = bets.l2base;
      if (bin != null) {
        binBuf.fill(0);
        bases.forEach((bs, i) => { if (i < 6) binBuf.set(bs.x, i * NB); });
        fs.writeSync(bin, Buffer.from(binBuf.buffer, binBuf.byteOffset, binBuf.byteLength));
      }
      if (dist != null) {
        const dd = ctx.buildTrifectaProbDist(bets.marks) || {};
        TRIFECTA_ORDER.forEach((k, q) => { distBuf[q] = dd[k] || 0; }); // 出ない艇を含む組は 0
        fs.writeSync(dist, Buffer.from(distBuf.buffer, distBuf.byteOffset, distBuf.byteLength));
      }
      const row = {
        d: ymd, s: sid, r: rno, b: order, win: fin[0].racer_boat_number, m: bases.length ? bases[0].mode : 0,
        fc: bases.map((bs) => bs.course), fo: bets.formOk ? 1 : 0,
        f: bin != null ? undefined : bases.map((bs) => bs.x.map((x) => Math.round(x * 1e4) / 1e4)),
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
    // 夜: その日の結果を、翌日からの入力に足す（その日の予想には入れない）。
    //   formLag = 集計を何日遅らせるか（本番で集計の更新が遅れた時の影響を測る。既定 0 = その晩に足す）
    formQueue.push([ymd, programs, (vj && vj.previews) || [], results]);
    while (formQueue.length > (a.formLag || 0)) {
      const q = formQueue.shift();
      FU.formApplyDay(ctx.formDB, q[0], q[1], q[2], q[3]);
    }
    pushRecentResults(ctx.racerDB, results);
    window.push(stadiumCountsOfDay(results));
    while (window.length > STADIUM_WINDOW_DAYS) window.shift();
  }
  if (out != null) fs.closeSync(out);
  if (bin != null) fs.closeSync(bin);
  if (dist != null) fs.closeSync(dist);
  if (a.formOut) fs.writeFileSync(a.formOut, JSON.stringify(FU.formSerialize(ctx.formDB)));
  return { days, races, rows, features: Array.from(ctx.FEATURE_PIPELINE).map((f) => f.name), courseWinRate: [1, 2, 3, 4, 5, 6].map((c) => ctx.COURSE_WIN_RATE[c]) };
}

// ---------- CLI ----------

function parseArgs(argv) {
  const a = { cmd: argv[0], handbooks: [], from: '20000101', to: '20991231' };
  for (let i = 1; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--up') a.up = argv[++i];
    else if (t === '--out') a.out = argv[++i];
    else if (t === '--in') a.in = argv[++i];
    else if (t === '--in-morning') a.inMorning = argv[++i];
    else if (t === '--from') a.from = argv[++i];
    else if (t === '--to') a.to = argv[++i];
    else if (t === '--weights') a.weightsFile = argv[++i];
    else if (t === '--order') a.orderFile = argv[++i];
    else if (t === '--no-previews') a.noPreviews = true;
    else if (t === '--model') a.modelFile = argv[++i];
    else if (t === '--form') a.formFile = argv[++i];
    else if (t === '--form-out') a.formOut = argv[++i];
    else if (t === '--form-lag') a.formLag = +argv[++i];
    else if (t === '--bin') a.bin = argv[++i];
    else if (t === '--dist') a.dist = argv[++i];
    else if (t === '--no-order') a.noOrder = true;
    else if (t === '--bet-method') a.betMethod = argv[++i];
    else if (t === '--save') a.save = argv[++i];
    else if (t === '--half-life-years') {
      a.halfLifeYears = +argv[++i];
      if (!(Number.isFinite(a.halfLifeYears) && a.halfLifeYears > 0)) throw new Error('--half-life-years は正の数（年）');
    }
    else if (t === '--t2-half-life-years') {
      a.t2HalfLifeYears = +argv[++i];
      if (!(Number.isFinite(a.t2HalfLifeYears) && a.t2HalfLifeYears > 0)) throw new Error('--t2-half-life-years は正の数（年）');
    }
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
    if (a.formFile) a.form = JSON.parse(fs.readFileSync(a.formFile, 'utf8'));
    if (a.modelFile) {
      const m = JSON.parse(fs.readFileSync(a.modelFile, 'utf8'));
      a.weights = m.weights;
      a.order = m.order;
    }
    const r = runFeatures(a);
    console.log('days ' + r.days + ' / races ' + r.races + ' / 特徴量 ' + r.features.length + ' 個 → ' + a.out);
    fs.writeFileSync(a.out + '.names.json', JSON.stringify(r.features));
    return r;
  }
  if (a.cmd === 'emit') {
    if (!a.modelFile || !a.out) throw new Error('emit: --model <json> と --out <src/analysis/l2_weights.js> が要る');
    const m = JSON.parse(fs.readFileSync(a.modelFile, 'utf8'));
    if (!Array.isArray(m.weights) || !isOrderModel(m.order, m.weights.length)) throw new Error('emit: model の形が違う');
    fs.writeFileSync(a.out, emitWeightsModule(m));
    console.log('重み ' + m.weights.length + ' 個 → ' + a.out);
    return m;
  }
  if (a.cmd === 'fit-model') {
    if (!a.in || !a.inMorning || !a.save) throw new Error('fit-model: --in <展示ありの記録,…> --in-morning <朝の記録,…> --save <model.json> が要る');
    const r = runFitModel({
      files: a.in.split(','), filesMorning: a.inMorning.split(','), from: a.from, to: a.to,
      halfLifeYears: a.halfLifeYears, t2HalfLifeYears: a.t2HalfLifeYears, log: console.log,
    });
    fs.writeFileSync(a.save, JSON.stringify(r));
    console.log('重み ' + r.dim + ' 個（先頭 ' + r.head + ' + 12 組 × ' + r.nb + ' 項目）→ ' + a.save);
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
  throw new Error('usage: node scripts/fit_l2_weights.mjs features|fit-model|emit|eval …（ファイルの先頭の説明を参照）');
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
  COURSE_WIN_RATE, FIT_L2, BET_METHODS, STADIUM_WINDOW_DAYS, RECENT_KEEP, TRIFECTA_ORDER,
  evalRows, isOrderModel, emitWeightsModule, eachLine, readModelRows, dayNumber, recencyWeights, stageData, refitTables, blockWeights, runFitModel,
  datesInRange, mergeHandbook, stadiumCountsOfDay, stadiumDbFromWindow, pushRecentResults, runFeatures, parseArgs, main,
};
