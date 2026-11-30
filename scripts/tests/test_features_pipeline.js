// Epic 12 (P1-B1): 特徴量パイプライン回帰テスト
//   buildL2Features (新パイプライン) と 旧 getL2Features の数値出力が
//   厳密に同一であることを検証する。妥協は禁物（重みの互換性に直結）。
//
// 実行: node scripts/tests/test_features_pipeline.js

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'app.js'), 'utf8');

// 旧 v1 実装 getL2FeaturesV1 を抽出（function 宣言）。2026-08-11 に 24 次元 pipeline
// との衝突回避のためリネーム済。ここでは後方互換（先頭 12 要素一致）の検証に使う。
//   Clearwing Phase 2 完遂続きで src/analysis/l2_features.js に extract された後、
//   BUILD:ANALYSIS_L2_FEATURES bundle 内に IIFE 経由で再注入される (esbuild 出力は
//   インデント有り)。regex は top-level と indented 両方に対応。
function extractFn(name, src){
  // まず top-level (行頭) を試す
  let re = new RegExp(`(^function\\s+${name}\\s*\\([\\s\\S]*?^\\})`, 'm');
  let m = src.match(re);
  if(m) return m[1];
  // 次に indented (IIFE bundle 内) を試す。brace 深度ベースで body 末尾を探す。
  const head = new RegExp(`(?:^|\\n)(\\s+)function\\s+${name}\\s*\\(`);
  const hm = src.match(head);
  if(!hm) throw new Error('cannot extract ' + name);
  const indent = hm[1];
  const startIdx = hm.index + hm[0].indexOf('function');
  // body の開始 '{' を探す
  let i = src.indexOf('{', startIdx);
  if(i < 0) throw new Error('no function body for ' + name);
  let depth = 0;
  for(; i < src.length; i++){
    const c = src[i];
    if(c === '{') depth++;
    else if(c === '}'){ depth--; if(depth === 0){ i++; break; } }
  }
  // インデント前置を剥がして top-level コード化
  const body = src.slice(startIdx, i);
  return body.replace(new RegExp('^' + indent, 'gm'), '');
}

// BUILD:FEATURES bundle 領域を抽出
const bundleMatch = html.match(/\/\* BUILD:FEATURES:START \*\/[\s\S]*?\/\* BUILD:FEATURES:END \*\//);
if(!bundleMatch) throw new Error('BUILD:FEATURES bundle missing');

// global helpers のスタブ
const ctx = vm.createContext({
  pf: (v) => parseFloat(v) || 0,
  // racerDB / stadiumDB が空想定 → null/0 fallback
  getRacerCourseWinRate: () => null,
  getStadiumCourseWinRate: () => 0,
  getRacerForm: () => null,
});

// bundle 注入（globalThis.getL2Features / buildL2Features を定義）
vm.runInContext(bundleMatch[0], ctx);

// 旧 inline 版を別名で読み込み（衝突回避）
const oldFnSrc = extractFn('getL2FeaturesV1', html).replace('function getL2FeaturesV1', 'function getL2Features_OLD');
vm.runInContext(oldFnSrc, ctx);

let pass = 0, fail = 0;
function t(name, ok){ if(ok){ console.log('  PASS:', name); pass++; } else { console.log('  FAIL:', name); fail++; } }
function near(a,b,tol){ return Math.abs(a-b) < (tol||1e-9); }

function arraysEqual(a, b){
  if(a.length !== b.length) return { ok:false, idx:-1, a:a.length, b:b.length };
  for(let i=0;i<a.length;i++){
    if(!near(a[i], b[i])) return { ok:false, idx:i, a:a[i], b:b[i] };
  }
  return { ok:true };
}

console.log('[FEATURE_PIPELINE 構造]');
// v2 (2026-05-24): 12 → 24 拡張 / v3 (2026-11-30): 平均 ST と風の表を足して 26
t('FEATURE_DIM_FEATURES === 26', ctx.FEATURE_DIM_FEATURES === 26);
t('FEATURE_PIPELINE.length === 26', ctx.FEATURE_PIPELINE.length === 26);
t('FEATURE_VERSION === 3', ctx.FEATURE_VERSION === 3);
// v3: 末尾の 2 つ。それより前（index 0..23）の名前と並びは v2 のまま（重みの並びと対応する）
t("spec[24].name === 'avgStAdv' / spec[25].name === 'windTable'",
  ctx.FEATURE_PIPELINE[24].name === 'avgStAdv' && ctx.FEATURE_PIPELINE[25].name === 'windTable');
t('v2 の名前（index 12..23）が保たれている',
  ['localWinPct', 'localTop2Pct', 'weightZ', 'ageNorm', 'weightAdjust', 'tiltRaw', 'waveCourse', 'tidePhaseCourse',
    'pairwiseH2H', 'classFieldSpread', 'motorFieldRank', 'recentWinRate'].every((n, i) => ctx.FEATURE_PIPELINE[12 + i].name === n));
// v1 互換: index 0..11 の spec 名が保たれているか (重み互換に必須)
const v1Names = ['natWinPct','motorRate','etRankNorm','courseNorm','classNorm','windCourse',
                 'racerCWR','stRankNorm','etComp','formScore','tiltAlign','stadCWR'];
v1Names.forEach((n, i) => {
  t(`v1 spec[${i}].name === '${n}' (backward-compat)`,
    ctx.FEATURE_PIPELINE[i] && ctx.FEATURE_PIPELINE[i].name === n);
});

console.log('');
console.log('[新旧 getL2Features 数値同一性]');
const samples = [
  // (boat, preview, weather, etRank, stRank, sid)
  [
    { racer_boat_number: 1, racer_number: 4444, racer_class_number: 1,
      racer_national_top_1_percent: 5.5, racer_assigned_motor_top_2_percent: 38 },
    { racer_course_number: 1, racer_start_timing: 0.13, racer_tilt_adjustment: -0.5 },
    { wind_speed: 3, wind_direction: 13 },   // 向かい風（公式の番号: 13 = 左向きの矢印）
    0, 0, '01'
  ],
  [
    { racer_boat_number: 4, racer_number: 5555, racer_class_number: 3,
      racer_national_top_1_percent: 4.2, racer_assigned_motor_top_2_percent: 32 },
    { racer_course_number: 4, racer_start_timing: 0.18, racer_tilt_adjustment: 0.5 },
    { wind_speed: 5, wind_direction: 12 },   // 向かい風
    3, 4, '02'
  ],
  [
    // weather/preview 欠損のケース
    { racer_boat_number: 6, racer_number: 6666, racer_class_number: 4,
      racer_national_top_1_percent: 3.8, racer_assigned_motor_top_2_percent: 28 },
    null, null, 5, 5, '03'
  ],
  [
    // class_number 欠損 → デフォルト 3 扱い
    { racer_boat_number: 2, racer_number: 7777,
      racer_national_top_1_percent: 4.8, racer_assigned_motor_top_2_percent: 35 },
    { racer_course_number: 2 },
    { wind_speed: 0 },
    1, 2, '04'
  ],
];

// v3: 新パイプラインは 26 要素を返す。旧 12 要素実装 (l2_features.js inline) との
// 比較は先頭 12 要素のみ (v1 互換性検証)。後半 (v2・v3 追加) は別途検証。
samples.forEach((args, i) => {
  const newOut = ctx.getL2Features.apply(null, args);
  const oldOut = ctx.getL2Features_OLD.apply(null, args);
  // 新は 26 要素、旧は 12 要素を期待
  t(`sample ${i+1}: 新出力 length === 26`, newOut.length === 26);
  t(`sample ${i+1}: 旧出力 length === 12`, oldOut.length === 12);
  // v1 互換: 先頭 12 要素は旧と完全一致
  const newV1 = newOut.slice(0, 12);
  const eq = arraysEqual(newV1, oldOut);
  t(`sample ${i+1}: 先頭 12 要素は旧 getL2Features と完全一致 (v1 backward-compat)`,
    eq.ok || (console.log(`  diff at idx=${eq.idx}: new=${eq.a} old=${eq.b}`), false));
  // v2 追加領域は finite
  const v2Region = newOut.slice(12, 24);
  t(`sample ${i+1}: v2 領域 (index 12..23) 全要素 finite`,
    v2Region.every(v => Number.isFinite(v)));
});

console.log('');
console.log('[NaN/Infinity 安定性]');
const badSample = [
  { racer_boat_number: 1, racer_number: 0, racer_class_number: NaN,
    racer_national_top_1_percent: NaN, racer_assigned_motor_top_2_percent: undefined },
  null, null, NaN, NaN, ''
];
const badOut = ctx.getL2Features.apply(null, badSample);
t('全要素が finite (NaN/Infinity を含まない)',
  badOut.every(v => Number.isFinite(v)));

// ─────────────────────────────────────────────────────────────
// 2026-08-11: bundle 結合後の実効次元を固定する。
//   critical(FEATURES=24次元) を rest(ANALYSIS_L2_FEATURES=12次元 legacy) が
//   後勝ちで上書きし、FEATURE_DIM=24 / l2weights=24 に対して 12 次元しか
//   供給されない状態が長期間見逃されていた。単体 module のテストでは
//   ロード順の問題を踏めないため、app.js 全体をロードして検証する。
// ─────────────────────────────────────────────────────────────
console.log('');
console.log('[bundle 結合後の実効次元 (ロード順の退行防止)]');
{
  const { makeCtx } = require('./_vm_harness');
  const full = makeCtx();
  const b = {
    racer_boat_number: 1, racer_number: 4001, racer_class_number: 1,
    racer_national_top_1_percent: 6, racer_local_top_2_percent: 40,
    racer_assigned_motor_top_2_percent: 35, racer_assigned_boat_top_2_percent: 34,
    racer_flying_count: 0,
  };
  const dim = full.getL2Features(b, null, null, 2, 2, 7).length;
  t(`globalThis.getL2Features が FEATURE_DIM(${full.FEATURE_DIM}) 次元を返す (実測 ${dim})`,
    dim === full.FEATURE_DIM);
  t('l2weights の長さと特徴量次元が一致する',
    full.l2weights.length === dim);
}

console.log('');
console.log(`=== Result: ${pass} passed, ${fail} failed ===`);
process.exit(fail === 0 ? 0 : 1);
