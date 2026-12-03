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
// v2 (2026-05-24): 12 → 24 拡張 / v3 (2026-11-30): 平均 ST と風の表を足して 26 /
// v4 (2026-12-01): 全データの集計と隣の艇との比べを足して 1 組 95 項目。重みは「展示あり / 朝」×「コース 1〜6」の 12 組
//   → 1 艇ぶんの特徴量は 先頭 4 + 12 組 × 95 = 1,144 個（その艇の組の所だけに値が入る）
// v5 (2026-12-03): 進入の動き 3 項目と場の印 24 項目を後ろに足して 1 組 122 項目 → 先頭 4 + 12 組 × 122 = 1,468 個
t('FEATURE_PIPELINE.length === 122（1 組ぶんの項目）', ctx.FEATURE_PIPELINE.length === 122 && ctx.L2_NB === 122);
t('L2_HEAD === 4 / L2_DIM === 4 + 12 × 122 === 1468', ctx.L2_HEAD === 4 && ctx.L2_DIM === 1468 && ctx.FEATURE_DIM_FEATURES === 1468);
t('FEATURE_VERSION === 5', ctx.FEATURE_VERSION === 5);
// v4 までの 95 個の名前と並びは変えない（重みの並びと対になっている）。96 個目から = 進入の動き 3 + 場の印 24
t("v4 の最後 = spec[94] 'nInSlow' / v5 = spec[95..97] 'mvAny'・'mvN'・'mvDir' / spec[98..121] = 'venue01'〜'venue24'",
  ctx.FEATURE_PIPELINE[94].name === 'nInSlow' &&
  ['mvAny', 'mvN', 'mvDir'].every((n, i) => ctx.FEATURE_PIPELINE[95 + i].name === n) &&
  Array.from({ length: 24 }, (_, i) => 'venue' + String(i + 1).padStart(2, '0')).every((n, i) => ctx.FEATURE_PIPELINE[98 + i].name === n));
// v3 までの 26 個（index 0..25）の名前と並びは変えない。27 個目は、いつも 1 の項目（コースごとの定数項を入れる所）
t("spec[24].name === 'avgStAdv' / spec[25].name === 'windTable' / spec[26].name === 'one'",
  ctx.FEATURE_PIPELINE[24].name === 'avgStAdv' && ctx.FEATURE_PIPELINE[25].name === 'windTable' && ctx.FEATURE_PIPELINE[26].name === 'one');
t('項目の名前に重なりが無い', new Set(Array.from(ctx.FEATURE_PIPELINE).map((f) => f.name)).size === 122);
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

// v5: 1 組ぶんの項目 (getL2Base の x) は 122 個。旧 12 要素実装 (l2_features.js inline) との比較は先頭 12 要素（v1 互換）。
//   展示あり = 出走する艇のうち 4 艇以上に展示タイムがある。ここでは 6 艇ぶんの展示タイムを付けて「展示あり」にする。
function raceOf(args) {
  const me = args[0];
  const others = [1, 2, 3, 4, 5, 6].filter((n) => n !== me.racer_boat_number).map((n) => ({
    racer_boat_number: n, racer_number: 9000 + n, racer_class_number: 3,
    racer_national_top_1_percent: 5, racer_assigned_motor_top_2_percent: 33,
  }));
  const pvb = {};
  [1, 2, 3, 4, 5, 6].forEach((n) => { pvb[String(n)] = { racer_course_number: n, racer_exhibition_time: 6.7 + n / 100 }; });
  if (args[1]) pvb[String(me.racer_boat_number)] = Object.assign({ racer_exhibition_time: 6.75 }, args[1]);
  return { allBoats: [me].concat(others), previewBoats: pvb };
}
samples.forEach((args, i) => {
  const extras = raceOf(args);
  const base = ctx.getL2Base.apply(null, args.concat([extras]));
  const newOut = base.x;
  const oldOut = ctx.getL2Features_OLD.apply(null, args);
  t(`sample ${i+1}: 1 組ぶんの項目は 122 個・展示あり (mode 0)`, newOut.length === 122 && base.mode === 0);
  t(`sample ${i+1}: 旧出力 length === 12`, oldOut.length === 12);
  // v1 互換: 先頭 12 要素は旧と完全一致
  const eq = arraysEqual(Array.from(newOut.slice(0, 12)), oldOut);
  t(`sample ${i+1}: 先頭 12 要素は旧 getL2Features と完全一致 (v1 backward-compat)`,
    eq.ok || (console.log(`  diff at idx=${eq.idx}: new=${eq.a} old=${eq.b}`), false));
  t(`sample ${i+1}: 全要素 finite`, Array.from(newOut).every(v => Number.isFinite(v)));
  // 1 艇ぶんの特徴量 (getL2Features): 先頭 [1, 組, 0, コース / 6]、その艇の組（展示あり × コース）の所だけに値
  const full = ctx.getL2Features.apply(null, args.concat([raceOf(args)]));
  const off = 4 + (base.course - 1) * 122;
  t(`sample ${i+1}: 1 艇ぶんは 1468 個・先頭 4 個・自分の組の所に 122 個`,
    full.length === 1468 && full[0] === 1 && full[1] === 0 && full[2] === 0 && near(full[3], base.course / 6) &&
    arraysEqual(Array.from(full.slice(off, off + 122)), Array.from(newOut)).ok);
  t(`sample ${i+1}: ほかの組の所は 0`, Array.from(full).every((v, k) => k < 4 || (k >= off && k < off + 122) || v === 0));
  t(`sample ${i+1}: l2BaseOf で元に戻る`, (() => {
    const back = ctx.l2BaseOf(full);
    return back.mode === 0 && back.course === base.course && arraysEqual(Array.from(back.x), Array.from(newOut)).ok;
  })());
});

console.log('');
console.log('[朝（展示が 4 艇未満）: 展示・気象を見ない。コースは枠]');
samples.forEach((args, i) => {
  // 展示タイムが無い（extras なし = その艇 1 艇だけのレース）→ 朝。旧実装に「展示なし・気象なし・順位 5 / 5」を渡した値と同じ
  const base = ctx.getL2Base.apply(null, args);
  const oldOut = ctx.getL2Features_OLD(args[0], null, null, 5, 5, args[5]);
  t(`sample ${i+1}: 朝 (mode 1)・コースは枠`, base.mode === 1 && base.course === args[0].racer_boat_number);
  const eq = arraysEqual(Array.from(base.x.slice(0, 12)), oldOut);
  t(`sample ${i+1}: 先頭 12 要素は、展示・気象なしの旧実装と同じ`,
    eq.ok || (console.log(`  diff at idx=${eq.idx}: new=${eq.a} old=${eq.b}`), false));
  const full = ctx.getL2Features.apply(null, args);
  const off = 4 + (6 + base.course - 1) * 122;
  t(`sample ${i+1}: 朝の組（後ろの 6 組）の所に入る`,
    full[1] === 1 && arraysEqual(Array.from(full.slice(off, off + 122)), Array.from(base.x)).ok &&
    Array.from(full).every((v, k) => k < 4 || (k >= off && k < off + 122) || v === 0));
});

// ─────────────────────────────────────────────────────────────
// 2026-12-01: 集計 (formDB) から作る項目の式。読む側の関数 (formRacerView など) を差し替えて、渡した値がどの項目に
//   どの大きさで入るかを 1 つずつ確かめる（読む側そのものは test_form_state.js）。
// ─────────────────────────────────────────────────────────────
console.log('');
console.log('[集計からの項目: 式・展示ありと朝の分け方・隣の艇]');
const NAME_IDX = {};
Array.from(ctx.FEATURE_PIPELINE).forEach((f, i) => { NAME_IDX[f.name] = i; });
// 選手の値（登録番号ごと）・モーターの値（モーター番号ごと）。番号ごとに違う値にして、取り違えが分かるようにする
function rvOf(n) {
  return { has: true, jr: 0.1 * n, jd: 0.01 * n, cN: 100, cWin: 0.3 + n / 100, cTop2: 0.5 + n / 100, cTop3: 0.6 + n / 100, cSt: 0.15, cFin: -0.2,
    sN: 30, sRes: -0.1 * n, sSt: 0.16, sF: 0.01, lN: 200, lRes: 0.05 * n, lSt: 0.1 + n / 100, lF: 0.02,
    serN: 4, serRes: -0.3, serSt: 0.14, serEx: -0.02, serWin: 1 };
}
function mvOf(n) { return { n: 20, res: 0.2 + n / 100, top2: 0.4, ex: -0.01, n30: 6, res30: -0.3 - n / 100, jm: 0.5 + n / 100 }; }
function formHelpers(over) {
  const calls = [];
  const h = Object.assign({
    pf: (v) => parseFloat(v) || 0,
    formDB: { day: 100, r: {}, m: {}, vc: {} },
    formDayNum: () => 101,
    formAsOf: (db) => db,
    formRacerView: (db, rid, course, sid, d) => { calls.push({ rid: rid, course: course, sid: sid, d: d }); return rvOf(rid - 9000); },
    formMotorView: (db, sid, mno) => mvOf(mno - 20),
    formVenueView: (db, sid, course) => ({ win: 0.5 + course / 100, top2: 0.6 + course / 100, top3: 0.7 + course / 100 }),
  }, over || {});
  h.calls = calls;
  return h;
}
// 6 艇のレース。ex = 艇番の順の展示タイム（null = 値なし）、courses = 展示の進入、over = 番組表の欄の上書き
function formRace(opt) {
  const o = opt || {};
  const ex = o.ex || [6.70, 6.72, 6.74, 6.76, 6.78, 6.80];
  const boats = [1, 2, 3, 4, 5, 6].map((n) => Object.assign({
    racer_boat_number: n, racer_number: 9000 + n, racer_class_number: 3, racer_national_top_1_percent: 5,
    racer_national_top_2_percent: 40, racer_national_top_3_percent: 65,
    racer_assigned_motor_number: 20 + n, racer_assigned_motor_top_2_percent: 33,
  }, (o.over || {})[n] || {}));
  const pvb = {};
  [1, 2, 3, 4, 5, 6].forEach((n) => {
    pvb[String(n)] = { racer_course_number: o.courses ? o.courses[n - 1] : n, racer_start_timing: 0.1 + n / 100 };
    if (ex[n - 1] != null) pvb[String(n)].racer_exhibition_time = ex[n - 1];
  });
  return { boats: boats, extras: { allBoats: boats, previewBoats: pvb, raceDate: '2026-12-01' } };
}
function baseOf(race, bn, h) {
  const b = race.boats[bn - 1];
  return ctx.buildL2Base(b, race.extras.previewBoats[String(bn)], { wind_speed: 2, wind_direction: 5 }, 2, 2, '12', h, race.extras);
}
const X = (base, name) => base.x[NAME_IDX[name]];
{
  const h = formHelpers();
  const race = formRace();
  const b2 = baseOf(race, 2, h);
  t('展示が 6 艇ぶんある → 展示あり (mode 0)', b2.mode === 0);
  t('rcN: そのコースの出走は 60 で打ち切って ÷ 30', near(X(b2, 'rcN'), 2));
  t('rcWin / rcTop2 / rcTop3: 選手のそのコースの率', near(X(b2, 'rcWin'), 0.32) && near(X(b2, 'rcTop2'), 0.52) && near(X(b2, 'rcTop3'), 0.62));
  t('rsRes は最近（短い方）・rlRes は長い方', near(X(b2, 'rsRes'), -0.2) && near(X(b2, 'rlRes'), 0.1));
  t('serN: 今節の出走 ÷ 6（12 で打ち切り）・serWin: 今節の 1 着 ÷ 3（5 で打ち切り）', near(X(b2, 'serN'), 4 / 6) && near(X(b2, 'serWin'), 1 / 3));
  t('serNone = 0（今節の出走あり）・racerNone = 0（集計に居る）', X(b2, 'serNone') === 0 && X(b2, 'racerNone') === 0);
  t('racerRating = 評価・racerRatingCourse = コースの組の上乗せ', near(X(b2, 'racerRating'), 0.2) && near(X(b2, 'racerRatingCourse'), 0.02));
  t('mtRes = モーターの残差（長い方）・mtRes30 = 直近・motorRating = モーターの評価',
    near(X(b2, 'mtRes'), 0.22) && near(X(b2, 'mtRes30'), -0.32) && near(X(b2, 'motorRating'), 0.52));
  t('mtN ÷ 30・mtN30 ÷ 15・mtTop2 − 0.33・mtNone = 0', near(X(b2, 'mtN'), 20 / 30) && near(X(b2, 'mtN30'), 6 / 15) && near(X(b2, 'mtTop2'), 0.07) && X(b2, 'mtNone') === 0);
  t('vcWin / vcTop2 / vcTop3: 場のそのコースの率', near(X(b2, 'vcWin'), 0.52) && near(X(b2, 'vcTop2'), 0.62) && near(X(b2, 'vcTop3'), 0.72));
  t('natTop2 = (全国 2 連率 − 30) ÷ 20・natTop3 = (全国 3 連率 − 45) ÷ 20', near(X(b2, 'natTop2'), 0.5) && near(X(b2, 'natTop3'), 1));
  // 隣の艇: 2 号艇の内隣は 1 号艇・外隣は 3 号艇。合わせた評価 = 選手の評価 + 上乗せ + モーターの評価
  t('inRating = 内隣の艇の「選手の評価 + 上乗せ + モーターの評価」', near(X(b2, 'inRating'), 0.1 + 0.01 + 0.51));
  t('c1Rating = 1 コースの艇の合わせた評価', near(X(baseOf(race, 4, h), 'c1Rating'), 0.1 + 0.01 + 0.51));
  t('stAdvIn = (内隣の ST − 自分の ST) × 10・stAdvOut = (外隣 − 自分) × 10', near(X(b2, 'stAdvIn'), (0.11 - 0.12) * 10) && near(X(b2, 'stAdvOut'), (0.13 - 0.12) * 10));
  // 1 レースの下ごしらえは 1 回だけ（6 艇ぶん呼んでも、選手の値を読むのは 6 回）
  const h2 = formHelpers();
  const race2 = formRace();
  [1, 2, 3, 4, 5, 6].forEach((n) => baseOf(race2, n, h2));
  t('レースの下ごしらえは 1 回だけ（6 艇ぶん作っても、選手の値を読むのは 6 回）', h2.calls.length === 6);
  t('選手の値は、その艇のコース・場・レースの日で読む', h2.calls.every((c, i) => c.rid === 9001 + i && c.course === i + 1 && c.sid === '12' && c.d === 101));
}
{
  // 展示ありと朝の境目: 展示タイム（5.5〜8.5 秒）のある艇が 4 艇以上
  const three = formRace({ ex: [6.70, 6.72, 6.74, null, null, null] });
  const four = formRace({ ex: [6.70, 6.72, 6.74, 6.76, null, null] });
  t('展示タイムが 3 艇 → 朝 (mode 1)', baseOf(three, 1, formHelpers()).mode === 1);
  t('展示タイムが 4 艇 → 展示あり (mode 0)', baseOf(four, 1, formHelpers()).mode === 0);
  // 範囲の外の値（0・5.4・8.6・99）は「展示タイムなし」
  const junk = formRace({ ex: [6.70, 6.72, 6.74, 5.4, 8.6, 99] });
  t('範囲の外の展示タイムは数えない（3 艇 + 範囲外 3 艇 → 朝）', baseOf(junk, 1, formHelpers()).mode === 1);
  const junk2 = formRace({ ex: [6.70, 6.72, 6.74, 6.76, 8.6, 0] });
  const bj = baseOf(junk2, 1, formHelpers());
  t('展示タイムの差は、範囲の中の艇の平均との差（× 10）', bj.mode === 0 && near(X(bj, 'exDiff'), (6.70 - 6.73) * 10, 1e-9));
  t('範囲の外の艇は「展示タイムなし」の印', X(baseOf(junk2, 5, formHelpers()), 'exNone') === 1 && X(baseOf(junk2, 5, formHelpers()), 'exDiff') === 0);
}
{
  // 朝（展示タイムが 4 艇未満）: 展示の進入・展示 ST が届いていても見ない。コースは枠
  const race = formRace({ ex: [6.70, 6.72, 6.74, null, null, null], courses: [2, 1, 3, 4, 5, 6] });
  const h = formHelpers();
  const b1 = baseOf(race, 1, h);
  t('朝: コースは枠（展示の進入が 2 コースでも、1 号艇は 1 コース）', b1.mode === 1 && b1.course === 1);
  t('朝: 選手の値も枠のコースで読む', h.calls.length === 6 && h.calls.every((c, i) => c.course === i + 1));
  t('朝: 場の値も枠のコース', near(X(b1, 'vcWin'), 0.51));
  const rows = race.extras._l2race.rows;
  t('朝: 展示 ST・展示タイムの差は持たない（値が届いていても）', [1, 2, 3, 4, 5, 6].every((n) => Number.isNaN(rows[n].exSt) && Number.isNaN(rows[n].exd) && rows[n].course === n));
  t('朝: 展示・気象の項目は 0', ['exDiff', 'exSt', 'exStF', 'exNone', 'exStNone', 'courseMoved', 'wind', 'windTail', 'wxNone', 'exStAdvIn', 'exStAdvOut'].every((k) => X(b1, k) === 0));
  // 展示ありなら、展示の進入がコース
  const full = formRace({ courses: [2, 1, 3, 4, 5, 6] });
  const hf = formHelpers();
  const f1 = baseOf(full, 1, hf);
  t('展示あり: コースは展示の進入（1 号艇が 2 コース）・courseMoved = 1', f1.mode === 0 && f1.course === 2 && X(f1, 'courseMoved') === 1 && hf.calls[0].course === 2);
  t('展示あり: 内隣は、進入で 1 つ内の艇（2 コースの 1 号艇の内隣 = 1 コースの 2 号艇）', near(X(f1, 'inRating'), 0.2 + 0.02 + 0.52));
}
{
  // v5 (2026-12-03): 進入の動き（展示ありの時だけ）。mvAny = 枠と違うコースに入った艇がいる / mvN = その艇の数 ÷ 6 /
  //   mvDir = この艇が何コース内へ動いたか ÷ 3（内へ = 正）
  const MV = ['mvAny', 'mvN', 'mvDir'];
  const still = formRace();
  t('枠なり（どの艇も枠どおり）: 進入の動きの 3 項目は、どの艇も 0',
    [1, 2, 3, 4, 5, 6].every((n) => MV.every((k) => X(baseOf(still, n, formHelpers()), k) === 0)));
  t('枠なり: 下ごしらえの mvN は 0', [1, 2, 3, 4, 5, 6].every((n) => still.extras._l2race.rows[n].mvN === 0));
  // 1 号艇と 2 号艇が入れ替わる（2 艇が動く）
  const swap = formRace({ courses: [2, 1, 3, 4, 5, 6] });
  const sb = [1, 2, 3, 4, 5, 6].map((n) => baseOf(swap, n, formHelpers()));
  t('2 艇が入れ替わる: mvAny は 6 艇とも 1（動いていない艇にも付く = レースの印）', sb.every((b) => X(b, 'mvAny') === 1));
  t('2 艇が入れ替わる: mvN = 2 ÷ 6（6 艇とも同じ値）', sb.every((b) => near(X(b, 'mvN'), 2 / 6)));
  t('mvDir: 外へ出た 1 号艇（1 → 2 コース）は −1/3・内へ入った 2 号艇（2 → 1 コース）は +1/3・ほかは 0',
    near(X(sb[0], 'mvDir'), -1 / 3) && near(X(sb[1], 'mvDir'), 1 / 3) && [2, 3, 4, 5].every((i) => X(sb[i], 'mvDir') === 0));
  t('courseMoved（この艇が動いたか）は動いた 2 艇だけ・mvAny とは別', X(sb[0], 'courseMoved') === 1 && X(sb[1], 'courseMoved') === 1 && X(sb[2], 'courseMoved') === 0);
  // 6 号艇が 2 コースへ（前付け）: 2〜5 号艇は 1 つずつ外へ。動いたのは 5 艇
  const front = formRace({ courses: [1, 3, 4, 5, 6, 2] });
  const fb = [1, 2, 3, 4, 5, 6].map((n) => baseOf(front, n, formHelpers()));
  t('前付け（6 号艇が 2 コース）: mvN = 5 ÷ 6・6 号艇の mvDir = (6 − 2) ÷ 3・押し出された艇は −1/3・1 号艇は 0',
    fb.every((b) => near(X(b, 'mvN'), 5 / 6) && X(b, 'mvAny') === 1) && near(X(fb[5], 'mvDir'), 4 / 3) &&
    [1, 2, 3, 4].every((i) => near(X(fb[i], 'mvDir'), -1 / 3)) && X(fb[0], 'mvDir') === 0 && X(fb[0], 'courseMoved') === 0);
  // 朝（展示タイムが 4 艇未満）は、展示の進入が届いていても見ない
  const morning = formRace({ ex: [6.70, 6.72, 6.74, null, null, null], courses: [2, 1, 3, 4, 5, 6] });
  t('朝: 進入の動きの 3 項目は 0（展示の進入が届いていても）',
    [1, 2, 3, 4, 5, 6].every((n) => { const b = baseOf(morning, n, formHelpers()); return b.mode === 1 && MV.every((k) => X(b, k) === 0); }) &&
    morning.extras._l2race.rows[1].mvN === 0);
  // 展示の進入が届いていない艇は、枠のコースとみなす（動いていない扱い）
  const part = formRace({ courses: [1, 2, 4, 3, 5, 6] });
  delete part.extras.previewBoats['3'].racer_course_number;
  const pb = baseOf(part, 4, formHelpers());
  t('展示の進入が無い艇は枠のコース = 動いていない（数えるのは、進入が届いた 4 号艇だけ）', near(X(pb, 'mvN'), 1 / 6) && X(pb, 'mvAny') === 1 && near(X(pb, 'mvDir'), 1 / 3));
  // 欠場のあるレース: 枠（内から何番目か）と比べる。3 号艇が欠場 → 4 号艇の枠は 3。4 号艇が 3 コースなら動いていない
  const absent = formRace();
  absent.extras.allBoats = absent.boats.filter((b) => b.racer_boat_number !== 3);
  absent.extras.frames = { 1: 1, 2: 2, 4: 3, 5: 4, 6: 5 };
  [[1, 1], [2, 2], [4, 3], [5, 4], [6, 5]].forEach(([bn, c]) => { absent.extras.previewBoats[String(bn)].racer_course_number = c; });
  delete absent.extras.previewBoats['3'];
  const ab = baseOf(absent, 4, formHelpers());
  t('欠場のあるレース: 艇番でなく枠と比べる（4 号艇が 3 コース = 枠どおり → 動きなし）', ab.course === 3 && MV.every((k) => X(ab, k) === 0) && X(ab, 'courseMoved') === 0);
}
{
  // v5 (2026-12-03): 場の印（その場なら 1）。24 場
  const V = (n) => 'venue' + String(n).padStart(2, '0');
  const at = (sid) => ctx.buildL2Base(formRace().boats[1], formRace().extras.previewBoats['2'], null, 2, 2, sid, formHelpers(), formRace().extras);
  t('場の印: その場の所だけ 1（場 12 → venue12）。ほかの 23 個は 0', (() => {
    const b = at('12');
    return X(b, 'venue12') === 1 && Array.from({ length: 24 }, (_, i) => i + 1).every((n) => n === 12 || X(b, V(n)) === 0);
  })());
  t('場の番号は、数でも文字（"01"・"1"）でも同じ', [1, '1', '01'].every((sid) => X(at(sid), 'venue01') === 1 && X(at(sid), 'venue02') === 0));
  t('24 場すべてに、ちょうど 1 つ印が付く', Array.from({ length: 24 }, (_, i) => i + 1).every((sid) => {
    const b = at(sid);
    let sum = 0;
    for (let n = 1; n <= 24; n++) sum += X(b, V(n));
    return sum === 1 && X(b, V(sid)) === 1;
  }));
  t('場の番号が範囲の外（0・25・空）なら、印は付かない', [0, 25, '', null, undefined].every((sid) => {
    const b = at(sid);
    for (let n = 1; n <= 24; n++) if (X(b, V(n)) !== 0) return false;
    return true;
  }));
  // 朝（展示なし）にも付く
  const m = ctx.buildL2Base(formRace().boats[1], null, null, 5, 5, '07', formHelpers(), formRace({ ex: [null, null, null, null, null, null] }).extras);
  t('朝にも場の印は付く', m.mode === 1 && X(m, 'venue07') === 1 && X(m, 'venue12') === 0);
}
{
  // 新しいモーターの日（番組表のモーター 2 連率が 0 の艇が 4 艇以上）は、モーターの集計を見ない
  const zero = (ns) => { const o = {}; ns.forEach((n) => { o[n] = { racer_assigned_motor_top_2_percent: 0 }; }); return o; };
  const fresh = baseOf(formRace({ over: zero([1, 2, 3, 4]) }), 5, formHelpers());
  t('新しいモーターの日: モーターの項目は 0・mtNone = 1', X(fresh, 'mtNone') === 1 && X(fresh, 'motorRating') === 0 && X(fresh, 'mtRes') === 0 && X(fresh, 'mtN') === 0);
  t('新しいモーターの日: 隣の艇の合わせた評価にもモーターを足さない', near(X(fresh, 'inRating'), 0.4 + 0.04));
  const some = baseOf(formRace({ over: zero([1, 2, 3]) }), 5, formHelpers());
  t('2 連率 0 の艇が 3 艇までなら、モーターの集計を使う', X(some, 'mtNone') === 0 && near(X(some, 'motorRating'), 0.55));
  // 集計にモーターが無い
  const none = baseOf(formRace(), 2, formHelpers({ formMotorView: () => null }));
  t('集計に無いモーター: mtNone = 1・項目は 0', X(none, 'mtNone') === 1 && X(none, 'motorRating') === 0 && near(X(none, 'inRating'), 0.11));
}
{
  // 集計が使えない（その日の結果が入っている・まだ届いていない）→ 集計の項目は「無い」の値。レースの下ごしらえに ok = false
  const race = formRace();
  const b = baseOf(race, 2, formHelpers({ formAsOf: () => null }));
  t('集計が使えない: ok = false・選手の項目は「無い」の値', race.extras._l2race.ok === false && X(b, 'racerNone') === 1 && X(b, 'rcWin') === 0 && X(b, 'mtNone') === 1);
  const race2 = formRace();
  baseOf(race2, 2, formHelpers());
  t('集計が使える: ok = true', race2.extras._l2race.ok === true);
  const race3 = formRace();
  baseOf(race3, 2, formHelpers({ formDB: null }));
  t('集計がまだ無い (null): ok = false', race3.extras._l2race.ok === false);
  // レースの日が無い時は、集計の次の日とみなす
  const seen = [];
  const race4 = formRace();
  delete race4.extras.raceDate;
  baseOf(race4, 2, formHelpers({ formAsOf: (db, d) => { seen.push(d); return db; }, formDayNum: () => { throw new Error('日付が無いのに呼ばれた'); } }));
  t('レースの日が無い: 集計の次の日のレースとみなす', seen.length === 1 && seen[0] === 101);
  const race5 = formRace();
  const seen5 = [];
  baseOf(race5, 2, formHelpers({ formAsOf: (db, d) => { seen5.push(d); return db; }, formDayNum: (ymd) => (ymd === '20261201' ? 777 : -1) }));
  t('レースの日がある: その日（ハイフンを外して渡す）', seen5.length === 1 && seen5[0] === 777);
}

console.log('');
console.log('[NaN/Infinity 安定性]');
const badSample = [
  { racer_boat_number: 1, racer_number: 0, racer_class_number: NaN,
    racer_national_top_1_percent: NaN, racer_assigned_motor_top_2_percent: undefined },
  null, null, NaN, NaN, ''
];
const badOut = ctx.getL2Features.apply(null, badSample);
t('全要素が finite (NaN/Infinity を含まない)',
  badOut.length === 1468 && Array.from(badOut).every(v => Number.isFinite(v)));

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
    dim === full.FEATURE_DIM && dim === 1468);
  t('l2weights の長さと特徴量次元が一致する（重みは src/analysis/l2_weights.js が入れる）',
    full.l2weights.length === dim && full.L2_INIT_WEIGHTS.length === dim && full.l2weights === full.L2_INIT_WEIGHTS);
  t('重みは空ではない（どの組にも 0 でない重みがある）', (() => {
    for (let g = 0; g < 12; g++) {
      let nz = 0;
      for (let k = 0; k < 122; k++) if (full.l2weights[4 + g * 122 + k] !== 0) nz++;
      if (nz < 20) return false;
    }
    return full.l2weights.slice(0, 4).every((v) => v === 0);
  })());
}

console.log('');
console.log(`=== Result: ${pass} passed, ${fail} failed ===`);
process.exit(fail === 0 ? 0 : 1);
