// P1-B1 (Epic 12): 特徴量パイプライン
//
// L2 ロジスティック回帰の特徴量を「宣言的 spec の配列」として一箇所に集約。
// 旧: assets/app.js の getL2Features 内に inline で散在（拡張・テスト困難）
// 新: src/utils/features.js に FEATURE_PIPELINE として spec を列挙、build.mjs で bundle 注入
//
// 2026-05-24 (v2): 12 → 24 次元に拡張 (Tier 1 改善)。
//   追加: 当地勝率 / 体重 / 年齢 / 調整重 / 生 tilt / 波×course / 潮汐×course /
//         pairwise H2H / class 分散 / motor 順位 / 直近 form / 当地2連率
//   既存 12 weights は MIGRATIONS[3] で 24 にゼロパディング、追加 12 weights=0 開始。
//
// 2026-11-30 (v3): 24 → 26 次元（docs/BACKTEST.md「学習の層の最初の重み」）。
//   - avgStAdv: 選手の平均 ST（番組表の racer_average_start_timing）。それまで予想のどこにも入っていなかった。
//   - windTable: 風の表（場 × 風の区分 × コース。score_helpers.js の windLogRatio）。L1 の採点には 2026-11-29 から
//     入っているが、L1 と L2 の混ぜ方を「L1 は 5%」に固定したので、L2 にも入れないと最終の確率にほとんど効かない。
//   重みは assets/app.js の L2_INIT_WEIGHTS（26 個とも過去のレースで当てはめた値）。保存済みの重みは MIGRATIONS[7] で消す。
//   このファイルは 2026-11-30 から rest（scripts/split_app.py の REST_ONLY_BUILD_MARKERS）。起動時には読まれない。
//
// 特徴量を追加する場合:
//   1) FEATURE_PIPELINE に {name, fn(ctx)} を append
//   2) FEATURE_VERSION を bump（既存 L2 重みは migration が必要になる）
//   3) FEATURE_DIM 定数も同期 (safe_storage.js, assets/app.js, assets/worker_predictor.js)
//
// 設計原則:
//   - 各 fn は副作用なし、戻り値は数値（NaN は 0 として扱われる前提）
//   - ctx は買い目共通の事前計算済みヘルパ（pf / racerCWR 等）を保持
//   - 順序は L2 重み配列のインデックスと厳密に対応するため変更厳禁

'use strict';

const FEATURE_VERSION = 5; // spec を変更したら bump
// 2026-12-01 (v4): 重みを「展示あり / 朝（展示なし）」×「コース 1〜6」の 12 組で別々に持つ。
//   特徴量の並び（1 艇ぶん = L2_DIM 個）= 先頭の L2_HEAD 個 + 12 組 × L2_NB 個。その艇の組（展示の有無・コース）の所だけに
//   値が入り、ほかの組は 0。l2Predict・学習・2 着 3 着の計算 (placeScores) は、今までどおり「重み × 特徴量の和」のまま。
//   先頭の L2_HEAD 個: [1, 朝なら 1, 0, コース ÷ 6]（l2Predict が index 3 からコースを読む。重みは 0）。
//   L2_NB = FEATURE_PIPELINE.length（1 組ぶんの項目の数。先頭 26 個は v3 までの項目で、並びも式も変えていない）。
// 2026-12-03 (v5): 1 組 95 → 122 項目（後ろに足した。前の 95 個の並びと式は変えていない）。
//   外したレースを条件ごとに数えると、1 コースの艇を高く見すぎる所が 2 つあった（docs/BACKTEST.md「外したレースのなぜなぜ分析」）:
//   - 展示で進入が動いたレース（1 コースの艇の予想 49.8%・実際 47.1%）→ 進入の動き 3 項目（mvAny・mvN・mvDir）
//   - 一部の場（戸田・芦屋・鳴門・桐生など。3〜4 ポイント）→ 場の印 24 項目（venue01〜venue24。コースごとの重みなので、
//     「その場の、そのコースの定数」になる）
const L2_HEAD = 4;

// ── 内部ヘルパ（spec から呼ばれる）──────────────────────────
function _windCourse(ctx) {
  if (!ctx.weather) return 0;
  const ws = ctx.weather.wind_speed || ctx.weather.race_wind || 0;
  const wd = ctx.weather.wind_direction || ctx.weather.race_wind_direction_number || 0;
  // 2026-11-27: 向かい風は 11〜15（公式の風向の番号はコース図の上の矢印で、13 = 左向き = 向かい風）。
  //   従来の 7〜11 は方位と仮定した値で、公式の番号では「スタンドへ向かう横風」に当たる。
  //   assets/app.js の HEAD_WIND_DIRS と同じ範囲（テストで固定）。
  const isHead = wd >= 11 && wd <= 15;
  if (isHead && ctx.course === 1) return -ws / 10;
  if (isHead && ctx.course >= 4) return ws / 20;
  return 0;
}

function _etComp(ctx) {
  if (ctx.etRank <= 1 && ctx.st > 0 && ctx.st <= 0.1) return 1;
  if (ctx.etRank >= 4 && ctx.st >= 0.15) return -1;
  return 0;
}

function _formScore(ctx) {
  // ctx.form は呼出側で getRacerForm から取得する（global 関数依存）
  return ctx.form ? ctx.form.score / 10 : 0;
}

function _tiltAlign(ctx) {
  const c = ctx.course,
    t = ctx.tilt;
  if (c <= 2 && t <= -0.5) return 1;
  if (c >= 4 && t >= 0.5) return 1;
  if ((c <= 2 && t >= 0.5) || (c >= 4 && t <= -0.5)) return -1;
  return 0;
}

// ── v2 追加: 波 × course (内 1 号艇は不利、外 4-6 号艇は相対的に有利)
function _waveCourse(ctx) {
  if (!ctx.weather) return 0;
  const wh = ctx.weather.wave_height || ctx.weather.race_wave || 0;
  if (ctx.course === 1) return -wh / 10;
  if (ctx.course >= 4) return wh / 20;
  return 0;
}

// ── v2 追加: 潮汐 × course (海水場のみ、phase により傾向あり)
//   TIDE_PHASE_COURSE_BIAS: high/low/rising/falling × 1..6
//   既存 TIDE_COURSE_BIAS と独立した重み学習を可能に
const TIDE_PHASE_COURSE_BIAS = Object.freeze({
  high: [0, +0.1, +0.05, 0, -0.05, -0.1, -0.1],
  low: [0, -0.1, -0.05, 0, +0.05, +0.1, +0.1],
  rising: [0, +0.05, 0, 0, 0, -0.05, -0.05],
  falling: [0, -0.05, 0, 0, 0, +0.05, +0.05],
});
function _tidePhaseCourse(ctx) {
  const extras = ctx.extras;
  if (!extras) return 0;
  const helpers = ctx.helpers || {};
  const classify = helpers.classifyTidePhase || globalThis.classifyTidePhase;
  const tideData = helpers.tideData || globalThis.tideData;
  if (typeof classify !== 'function' || !tideData || !tideData.stadiums) return 0;
  const entry = tideData.stadiums[String(ctx.sid)];
  if (!entry || entry.type !== 'saltwater') return 0;
  const hour = extras.raceHour;
  if (hour == null) return 0;
  const phase = classify(entry, hour);
  if (!phase) return 0;
  const row = TIDE_PHASE_COURSE_BIAS[phase];
  return (row && row[ctx.course]) || 0;
}

// ── v2 追加: pairwise H2H (このレース内 5 艇との対戦成績)
function _pairwiseH2H(ctx) {
  const extras = ctx.extras;
  if (!extras || !Array.isArray(extras.allBoats)) return 0;
  const helpers = ctx.helpers || {};
  const pwScore = helpers.pairwiseScore || globalThis.pairwiseScore;
  if (typeof pwScore !== 'function') return 0;
  const oppRids = [];
  for (let i = 0; i < extras.allBoats.length; i++) {
    const ob = extras.allBoats[i];
    const orid = ob && ob.racer_number;
    if (orid && orid !== ctx.rid) oppRids.push(orid);
  }
  if (oppRids.length === 0) return 0;
  const r = pwScore(ctx.rid, ctx.sid, oppRids);
  // r.score は ±2 にクリップ済 → /2 で ±1 に
  return r && Number.isFinite(r.score) ? r.score / 2 : 0;
}

// ── v2 追加: class 分散 (混戦度、レース内で大きいほど波乱)
function _classFieldSpread(ctx) {
  const extras = ctx.extras;
  if (!extras || !Array.isArray(extras.allBoats) || extras.allBoats.length < 2) return 0;
  const classes = [];
  for (let i = 0; i < extras.allBoats.length; i++) {
    const cn = extras.allBoats[i] && extras.allBoats[i].racer_class_number;
    if (cn != null) classes.push(cn);
  }
  if (classes.length < 2) return 0;
  let sum = 0;
  for (let i = 0; i < classes.length; i++) sum += classes[i];
  const mean = sum / classes.length;
  let varSum = 0;
  for (let i = 0; i < classes.length; i++) varSum += (classes[i] - mean) ** 2;
  return Math.sqrt(varSum / classes.length) / 2; // ±1 程度に正規化
}

// ── v2 追加: motor 順位 (このボートのモーター top2 % がレース内何位か / 6)
function _motorFieldRank(ctx) {
  const extras = ctx.extras;
  if (!extras || !Array.isArray(extras.allBoats) || extras.allBoats.length < 2) return 0.5;
  const myMotor = ctx.pf(ctx.boat.racer_assigned_motor_top_2_percent);
  if (!Number.isFinite(myMotor) || myMotor === 0) return 0.5;
  let rank = 1;
  for (let i = 0; i < extras.allBoats.length; i++) {
    const om = ctx.pf(extras.allBoats[i].racer_assigned_motor_top_2_percent);
    if (Number.isFinite(om) && om > myMotor) rank++;
  }
  return rank / 6;
}

// ── v2 追加: 直近 10 走の 1 着率 (form.score より粒度高い情報)
function _recentWinRate(ctx) {
  const helpers = ctx.helpers || {};
  const racerDB = helpers.racerDB || globalThis.racerDB;
  if (!racerDB || !racerDB[ctx.rid]) return 0;
  const recent = racerDB[ctx.rid].recentResults;
  if (!Array.isArray(recent) || recent.length < 5) return 0;
  const slice = recent.slice(-10);
  let wins = 0;
  for (let i = 0; i < slice.length; i++) {
    if (slice[i] === 1) wins++;
  }
  return wins / slice.length;
}

// ── v3 追加: 選手の平均 ST（番組表の値。速い = 正）
//   全選手の平均は 0.166・標準偏差 0.024（2026-06〜11 の番組表）。0.17 を 0 とし、0.1 秒の差を 1 にする（±1 で打ち切り）。
//   値の無い選手（新人など。全体の 2%）は 0 = 平均と同じ扱い。
const AVG_ST_CENTER = 0.17;
function _avgStAdv(ctx) {
  const st = ctx.pf(ctx.boat.racer_average_start_timing);
  if (!(st > 0)) return 0;
  return Math.max(-1, Math.min(1, (AVG_ST_CENTER - st) * 10));
}

// ── v3 追加: 風の表（その場・その風の区分での、そのコースの 1 着率の変わり方 = ln(その風の時 ÷ 場の平均)）
//   L1 の採点 (score_boat.js) が足しているのと同じ表・同じ読み方（風速と風向の番号）。気象が届いていない時は 0。
//   向かい風だけを見る windCourse（index 5）と違い、追い風・横風・弱い風の日も、場ごと・コースごとの値を持つ。
function _windTable(ctx) {
  if (!ctx.weather) return 0;
  const helpers = ctx.helpers || {};
  const ratio = helpers.windLogRatio || globalThis.windLogRatio;
  if (typeof ratio !== 'function') return 0;
  const ws = ctx.weather.wind_speed || ctx.weather.race_wind || 0;
  const wd = ctx.weather.wind_direction || ctx.weather.race_wind_direction_number || 0;
  return ratio(ctx.sid, ws, wd, ctx.course);
}

// ── v4 追加: 全データの集計 (form。src/analysis/form_state.js) と、隣の艇との比べ ──────────────
//   ctx.me = このレースのこの艇の下ごしらえ（_l2RaceCtx が 1 レースに 1 回作る）: 選手の値 rv・モーターの値 mv・
//   場の値 vv・展示タイムの差 exd・展示 ST exSt・内隣 inn / 外隣 outn / 1 コースの艇 c1（同じ形の行。無ければ null）・
//   枠と違うコースに入った艇の数 mvN。
//   値の無い時は 0（「無い」の印の項目を別に持つ）。大きさは、だいたい ±1 に収まるようにそろえてある。
const ST_CENTER = 0.17;
const _stc = (st) => (st > 0 || st === 0 ? (ST_CENTER - st) * 10 : 0); // ST（速い = 正）。NaN は 0
const _nz = (v) => (Number.isFinite(v) ? v : 0);
const _me = (ctx) => ctx.me || {};
const _rv = (ctx) => _me(ctx).rv || {};
const _mv = (ctx) => _me(ctx).mv || null;
const _full = (ctx) => _me(ctx).mode === 0;
function _windComp(ctx, sin) {
  const w = ctx.weather;
  if (!w) return 0;
  const ws = w.wind_speed || w.race_wind || 0;
  const wd = w.wind_direction || w.race_wind_direction_number || 0;
  if (!(wd >= 1 && wd <= 16)) return 0;
  const ang = ((wd - 5) * Math.PI) / 8; // 5 = 追い風・13 = 向かい風
  return ((sin ? Math.sin(ang) : Math.cos(ang)) * ws) / 5;
}
const _wx = (ctx, k1, k2) => (ctx.weather ? +ctx.weather[k1] || +ctx.weather[k2] || 0 : 0);
const _wxHave = (ctx) => {
  const w = ctx.weather;
  return (
    !!w &&
    !!(
      w.temperature ||
      w.water_temperature ||
      w.wind_speed ||
      w.wave_height ||
      w.wind_direction ||
      w.race_wind ||
      w.race_temperature
    )
  );
};
const _nbSt = (ctx, who) => {
  const o = _me(ctx)[who];
  const a = o && o.rv ? o.rv.lSt : NaN,
    b = _rv(ctx).lSt;
  return Number.isFinite(a) && Number.isFinite(b) ? (a - b) * 10 : 0;
};
const _nbExSt = (ctx, who) => {
  const o = _me(ctx)[who];
  const a = o ? o.exSt : NaN,
    b = _me(ctx).exSt;
  return _full(ctx) && Number.isFinite(a) && Number.isFinite(b) ? Math.max(-2, Math.min(2, (a - b) * 5)) : 0;
};
const FORM_FEATURES = [
  { name: 'one', fn: () => 1 },
  // 番組表（v3 までに無かった分）
  { name: 'fCount', fn: (ctx) => Math.min(3, ctx.pf(ctx.boat.racer_flying_count)) },
  { name: 'lCount', fn: (ctx) => Math.min(2, ctx.pf(ctx.boat.racer_late_count)) },
  { name: 'natTop2', fn: (ctx) => (ctx.pf(ctx.boat.racer_national_top_2_percent) - 30) / 20 },
  { name: 'natTop3', fn: (ctx) => (ctx.pf(ctx.boat.racer_national_top_3_percent) - 45) / 20 },
  {
    name: 'localTop3',
    fn: (ctx) =>
      ctx.pf(ctx.boat.racer_local_top_3_percent) > 0 ? (ctx.pf(ctx.boat.racer_local_top_3_percent) - 45) / 20 : 0,
  },
  {
    name: 'localNone',
    fn: (ctx) =>
      ctx.pf(ctx.boat.racer_local_top_1_percent) > 0 || ctx.pf(ctx.boat.racer_local_top_2_percent) > 0 ? 0 : 1,
  },
  { name: 'motorNone', fn: (ctx) => (ctx.pf(ctx.boat.racer_assigned_motor_top_2_percent) > 0 ? 0 : 1) },
  {
    name: 'boatRate',
    fn: (ctx) =>
      ctx.pf(ctx.boat.racer_assigned_boat_top_2_percent) > 0
        ? (ctx.pf(ctx.boat.racer_assigned_boat_top_2_percent) - 33) / 10
        : 0,
  },
  // 展示（展示ありの時だけ）
  { name: 'exDiff', fn: (ctx) => (_full(ctx) ? Math.max(-3, Math.min(3, _nz(_me(ctx).exd) * 10)) : 0) },
  { name: 'exNone', fn: (ctx) => (_full(ctx) && !Number.isFinite(_me(ctx).exd) ? 1 : 0) },
  {
    name: 'exSt',
    fn: (ctx) =>
      _full(ctx) && Number.isFinite(_me(ctx).exSt) ? (0.15 - Math.max(-0.3, Math.min(0.5, _me(ctx).exSt))) * 5 : 0,
  },
  { name: 'exStF', fn: (ctx) => (_full(ctx) && _me(ctx).exSt < 0 ? 1 : 0) },
  { name: 'exStNone', fn: (ctx) => (_full(ctx) && !Number.isFinite(_me(ctx).exSt) ? 1 : 0) },
  { name: 'courseMoved', fn: (ctx) => (_full(ctx) && ctx.course !== _me(ctx).frame ? 1 : 0) },
  // 気象（展示ありの時だけ）
  { name: 'wind', fn: (ctx) => _wx(ctx, 'wind_speed', 'race_wind') / 5 },
  { name: 'windTail', fn: (ctx) => _windComp(ctx, false) },
  { name: 'windCross', fn: (ctx) => _windComp(ctx, true) },
  { name: 'wave', fn: (ctx) => _wx(ctx, 'wave_height', 'race_wave') / 5 },
  { name: 'temp', fn: (ctx) => (_wxHave(ctx) ? (_wx(ctx, 'temperature', 'race_temperature') - 20) / 10 : 0) },
  {
    name: 'waterTemp',
    fn: (ctx) => (_wxHave(ctx) ? (_wx(ctx, 'water_temperature', 'race_water_temperature') - 20) / 10 : 0),
  },
  { name: 'weatherNo', fn: (ctx) => _wx(ctx, 'weather_number', 'race_weather_number') / 5 },
  { name: 'wxNone', fn: (ctx) => (_full(ctx) && !_wxHave(ctx) ? 1 : 0) },
  // 選手 × そのコース（半減期 720 日）
  { name: 'rcN', fn: (ctx) => Math.min(60, _nz(_rv(ctx).cN)) / 30 },
  { name: 'rcWin', fn: (ctx) => _nz(_rv(ctx).cWin) },
  { name: 'rcTop2', fn: (ctx) => _nz(_rv(ctx).cTop2) },
  { name: 'rcTop3', fn: (ctx) => _nz(_rv(ctx).cTop3) },
  { name: 'rcSt', fn: (ctx) => _stc(_rv(ctx).cSt) },
  { name: 'rcStNone', fn: (ctx) => (Number.isFinite(_rv(ctx).cSt) ? 0 : 1) },
  { name: 'rcFin', fn: (ctx) => _nz(_rv(ctx).cFin) },
  // 選手の全体（半減期 180 日 / 720 日）
  { name: 'rsN', fn: (ctx) => Math.min(150, _nz(_rv(ctx).sN)) / 100 },
  { name: 'rsRes', fn: (ctx) => _nz(_rv(ctx).sRes) },
  { name: 'rsSt', fn: (ctx) => _stc(_rv(ctx).sSt) },
  { name: 'rsF', fn: (ctx) => _nz(_rv(ctx).sF) * 10 },
  { name: 'rlN', fn: (ctx) => Math.min(400, _nz(_rv(ctx).lN)) / 300 },
  { name: 'rlRes', fn: (ctx) => _nz(_rv(ctx).lRes) },
  { name: 'rlSt', fn: (ctx) => _stc(_rv(ctx).lSt) },
  { name: 'rlStNone', fn: (ctx) => (Number.isFinite(_rv(ctx).lSt) ? 0 : 1) },
  { name: 'rlF', fn: (ctx) => _nz(_rv(ctx).lF) * 10 },
  // 今節（前の日まで）
  { name: 'serN', fn: (ctx) => Math.min(12, _nz(_rv(ctx).serN)) / 6 },
  { name: 'serRes', fn: (ctx) => _nz(_rv(ctx).serRes) },
  { name: 'serSt', fn: (ctx) => _stc(_rv(ctx).serSt) },
  { name: 'serEx', fn: (ctx) => Math.max(-3, Math.min(3, _nz(_rv(ctx).serEx) * 10)) },
  { name: 'serWin', fn: (ctx) => Math.min(5, _nz(_rv(ctx).serWin)) / 3 },
  { name: 'serNone', fn: (ctx) => (_rv(ctx).serN > 0 ? 0 : 1) },
  // モーター（その場・入れ替えてから）
  { name: 'mtN', fn: (ctx) => (_mv(ctx) ? Math.min(60, _mv(ctx).n) / 30 : 0) },
  { name: 'mtRes', fn: (ctx) => (_mv(ctx) ? _nz(_mv(ctx).res) : 0) },
  { name: 'mtTop2', fn: (ctx) => (_mv(ctx) ? _nz(_mv(ctx).top2) - 0.33 : 0) },
  { name: 'mtEx', fn: (ctx) => (_mv(ctx) ? Math.max(-3, Math.min(3, _nz(_mv(ctx).ex) * 10)) : 0) },
  { name: 'mtN30', fn: (ctx) => (_mv(ctx) ? Math.min(30, _mv(ctx).n30) / 15 : 0) },
  { name: 'mtRes30', fn: (ctx) => (_mv(ctx) ? _nz(_mv(ctx).res30) : 0) },
  { name: 'mtNone', fn: (ctx) => (_mv(ctx) ? 0 : 1) },
  { name: 'motorRating', fn: (ctx) => (_mv(ctx) ? _nz(_mv(ctx).jm) : 0) },
  // 場のそのコース（半減期 365 日）
  { name: 'vcWin', fn: (ctx) => _nz((_me(ctx).vv || {}).win) },
  { name: 'vcTop2', fn: (ctx) => _nz((_me(ctx).vv || {}).top2) },
  { name: 'vcTop3', fn: (ctx) => _nz((_me(ctx).vv || {}).top3) },
  // 選手の評価（全レースを 1 つずつ足して更新した強さ。相手の強さ・コース・モーターを考えた値）
  { name: 'racerRating', fn: (ctx) => _nz(_rv(ctx).jr) },
  { name: 'racerRatingCourse', fn: (ctx) => _nz(_rv(ctx).jd) },
  { name: 'racerNone', fn: (ctx) => (_rv(ctx).has ? 0 : 1) },
  // 隣の艇との比べ
  { name: 'stAdvIn', fn: (ctx) => _nbSt(ctx, 'inn') },
  { name: 'stAdvOut', fn: (ctx) => _nbSt(ctx, 'outn') },
  { name: 'stAdvC1', fn: (ctx) => _nbSt(ctx, 'c1') },
  { name: 'inRating', fn: (ctx) => (_me(ctx).inn ? _nz(_me(ctx).inn.jsum) : 0) },
  { name: 'outSt', fn: (ctx) => (_me(ctx).outn && _me(ctx).outn.rv ? _stc(_me(ctx).outn.rv.lSt) : 0) },
  { name: 'exStAdvIn', fn: (ctx) => _nbExSt(ctx, 'inn') },
  { name: 'exStAdvOut', fn: (ctx) => _nbExSt(ctx, 'outn') },
  { name: 'c1St', fn: (ctx) => (_me(ctx).c1 && _me(ctx).c1.rv ? _stc(_me(ctx).c1.rv.lSt) : 0) },
  { name: 'c1Rating', fn: (ctx) => (_me(ctx).c1 ? _nz(_me(ctx).c1.jsum) : 0) },
  { name: 'nInSlow', fn: (ctx) => _nz(_me(ctx).nInSlow) / 3 },
  // v5: 進入の動き（展示の進入が枠と違う時。朝は、コース = 枠として下ごしらえするので、いつも 0）。
  //   mvAny = このレースに、枠と違うコースに入った艇がいる / mvN = その艇の数 ÷ 6 /
  //   mvDir = この艇が何コース内へ動いたか ÷ 3（内へ = 正・外へ押し出された = 負）。この艇が動いたかは courseMoved（上）。
  { name: 'mvAny', fn: (ctx) => (_me(ctx).mvN > 0 ? 1 : 0) },
  { name: 'mvN', fn: (ctx) => _nz(_me(ctx).mvN) / 6 },
  { name: 'mvDir', fn: (ctx) => _nz(_me(ctx).frame - ctx.course) / 3 },
];
// v5: 場の印（その場なら 1。場の番号は 1〜24）。場ごとのコースの強さは vcWin などの集計にも入っているが、集計は 1 本の
//   重みで効くだけなので、場によって予想と実際がずれたままになる（当てはめに使った期間の中でも、1 コースで −1.8〜+3.2 ポイント）。
const VENUE_COUNT = 24;
for (let v = 1; v <= VENUE_COUNT; v++) {
  FORM_FEATURES.push({ name: 'venue' + (v < 10 ? '0' : '') + v, fn: (ctx) => (+ctx.sid === v ? 1 : 0) });
}

// ── 特徴量 spec（順序厳守）──────────────────────────────
const FEATURE_PIPELINE = Object.freeze(
  [
    // v1 (index 0..11) — 既存重み互換のため順序維持
    { name: 'natWinPct', fn: (ctx) => ctx.pf(ctx.boat.racer_national_top_1_percent) / 10 },
    { name: 'motorRate', fn: (ctx) => ctx.pf(ctx.boat.racer_assigned_motor_top_2_percent) / 100 },
    { name: 'etRankNorm', fn: (ctx) => (ctx.etRank + 1) / 6 },
    { name: 'courseNorm', fn: (ctx) => ctx.course / 6 },
    { name: 'classNorm', fn: (ctx) => (ctx.boat.racer_class_number || 3) / 4 },
    { name: 'windCourse', fn: _windCourse },
    { name: 'racerCWR', fn: (ctx) => ctx.racerCWR || ctx.pf(ctx.boat.racer_national_top_1_percent) / 100 },
    { name: 'stRankNorm', fn: (ctx) => (ctx.stRank + 1) / 6 },
    { name: 'etComp', fn: _etComp },
    { name: 'formScore', fn: _formScore },
    { name: 'tiltAlign', fn: _tiltAlign },
    { name: 'stadCWR', fn: (ctx) => ctx.stadCWR },
    // v2 (index 12..23) — 当初 weights=0 から学習開始
    { name: 'localWinPct', fn: (ctx) => ctx.pf(ctx.boat.racer_local_top_1_percent) / 10 },
    { name: 'localTop2Pct', fn: (ctx) => ctx.pf(ctx.boat.racer_local_top_2_percent) / 100 },
    {
      name: 'weightZ',
      fn: (ctx) => {
        const w = ctx.pf(ctx.boat.racer_weight);
        if (!w) return 0;
        return Math.max(-3, Math.min(3, (w - 52) / 2));
      },
    },
    {
      name: 'ageNorm',
      fn: (ctx) => {
        const a = ctx.pf(ctx.boat.racer_age);
        if (!a) return 0.5;
        return Math.max(0, Math.min(1, a / 60));
      },
    },
    {
      name: 'weightAdjust',
      fn: (ctx) => {
        const myPv = ctx.myPv || {};
        // 欄の名前は取得元で違う（Worker / scraper = racer_adjust_weight、上流 = racer_weight_adjustment）。
        //   展示の時に公式ページから読んだ値（前者）を優先する。採点 (score_boat) と表示 (_adjWeightOf) と同じ順。
        //   上流の値は、上流が展示の前に取った行では朝の計量のままで、まれに違う（2026-11-27 の本番: 323 艇中 3 艇、0.5kg）。
        return ctx.pf(myPv.racer_adjust_weight != null ? myPv.racer_adjust_weight : myPv.racer_weight_adjustment) / 5;
      },
    },
    { name: 'tiltRaw', fn: (ctx) => ctx.tilt }, // ctx.tilt は既に pf 済
    { name: 'waveCourse', fn: _waveCourse },
    { name: 'tidePhaseCourse', fn: _tidePhaseCourse },
    { name: 'pairwiseH2H', fn: _pairwiseH2H },
    { name: 'classFieldSpread', fn: _classFieldSpread },
    { name: 'motorFieldRank', fn: _motorFieldRank },
    { name: 'recentWinRate', fn: _recentWinRate },
    // v3 (index 24, 25)
    { name: 'avgStAdv', fn: _avgStAdv },
    { name: 'windTable', fn: _windTable },
    // v4 (index 26〜94): 全データの集計と、隣の艇との比べ / v5 (index 95〜121): 進入の動き 3 + 場の印 24
  ].concat(FORM_FEATURES)
);
const L2_NB = FEATURE_PIPELINE.length; // 1 組ぶんの項目の数
const L2_DIM = L2_HEAD + 12 * L2_NB; // 1 艇ぶんの特徴量の数 = 重みの数
const FEATURE_DIM_FEATURES = L2_DIM;

// ── レースごとの下ごしらえ（v4）: 1 レースに 1 回。extras に覚えておく ──────────────
//   extras: { allBoats（出走する艇の番組表の行）, previewBoats（previews の boats。キーは "1"〜"6"）, frames（欠場のある
//            レースの枠 = 内から何番目か）, raceDate（'YYYYMMDD' か 'YYYY-MM-DD'）}
//   展示あり (mode 0) = 出走する艇のうち 4 艇以上に展示タイムがある。それ以外は朝 (mode 1) で、展示・気象は見ない
//   （コースは枠）。分析と同じ分け方（docs/BACKTEST.md「全データの集計 (form)」）。
function _l2RaceCtx(extras, helpers, sid) {
  if (extras._l2race) return extras._l2race;
  const h = helpers || {};
  const pf = h.pf || ((v) => parseFloat(v) || 0);
  const boats = Array.isArray(extras.allBoats) ? extras.allBoats : [];
  const pvb = extras.previewBoats || {};
  const frames = extras.frames || null;
  const raw = h.formDB !== undefined ? h.formDB : globalThis.formDB;
  const dayNum = h.formDayNum || globalThis.formDayNum;
  const asOf = h.formAsOf || globalThis.formAsOf;
  const racerView = h.formRacerView || globalThis.formRacerView;
  const motorView = h.formMotorView || globalThis.formMotorView;
  const venueView = h.formVenueView || globalThis.formVenueView;
  // レースの日（番組表の race_date。無ければ、集計の次の日とみなす）と、その日の予想に使える集計
  //   （その日の結果が入っていない値。formAsOf が選ぶ。使える値が無ければ ok = false → 予想は L1 だけ）
  const ymd = extras.raceDate ? String(extras.raceDate).replace(/-/g, '') : '';
  const hasDb = !!raw && raw.day != null && typeof asOf === 'function' && typeof racerView === 'function';
  const d = hasDb ? (/^\d{8}$/.test(ymd) && typeof dayNum === 'function' ? dayNum(ymd) : raw.day + 1) : 0;
  const db = hasDb ? asOf(raw, d) : null;
  const ok = !!db;
  // 展示タイム: 出走する艇の平均との差（4 艇以上に値がある時）
  const ex = {};
  let exSum = 0,
    exN = 0;
  boats.forEach((b) => {
    const pv = pvb[String(b.racer_boat_number)];
    const t = pv ? pf(pv.racer_exhibition_time) : 0;
    if (t > 5.5 && t < 8.5) {
      ex[b.racer_boat_number] = t;
      exSum += t;
      exN++;
    }
  });
  const mode = exN >= 4 ? 0 : 1;
  // 新しいモーター（番組表のモーター 2 連率が 0 の艇が 4 艇以上）の日は、モーターの集計を見ない
  let zeroMotor = 0;
  boats.forEach((b) => {
    if (!(pf(b.racer_assigned_motor_top_2_percent) > 0)) zeroMotor++;
  });
  const newMotors = zeroMotor >= 4;
  const rows = boats.map((b) => {
    const bn = b.racer_boat_number;
    const pv = pvb[String(bn)] || null;
    const frame = frames && frames[bn] != null ? frames[bn] : bn;
    const course = mode === 0 && pv && pv.racer_course_number != null ? pv.racer_course_number : frame;
    const rv = ok ? racerView(db, b.racer_number || 0, course, sid, d) : null;
    const mno = pf(b.racer_assigned_motor_number);
    const mv = ok && !newMotors && typeof motorView === 'function' ? motorView(db, sid, mno, d) : null;
    const vv = ok && typeof venueView === 'function' ? venueView(db, sid, course, d) : null;
    const st = mode === 0 && pv && pv.racer_start_timing != null ? pf(pv.racer_start_timing) : NaN;
    return {
      bn: bn,
      frame: frame,
      course: course,
      mode: mode,
      rv: rv,
      mv: mv,
      vv: vv,
      exd: mode === 0 && ex[bn] != null ? ex[bn] - exSum / exN : NaN,
      exSt: st,
      jsum: (rv ? rv.jr + rv.jd : 0) + (mv ? mv.jm : 0),
      inn: null,
      outn: null,
      c1: null,
      nInSlow: 0,
      mvN: 0,
    };
  });
  // 進入の動き: 枠と違うコースに入った艇の数（朝はコース = 枠なので 0）
  let moved = 0;
  rows.forEach((r) => {
    if (r.course !== r.frame) moved++;
  });
  rows.forEach((r) => {
    r.mvN = moved;
  });
  const byCourse = rows.slice().sort((a, b) => a.course - b.course || a.bn - b.bn);
  for (let q = 0; q < byCourse.length; q++) {
    const r = byCourse[q];
    r.inn = q > 0 ? byCourse[q - 1] : null;
    r.outn = q < byCourse.length - 1 ? byCourse[q + 1] : null;
    r.c1 = byCourse[0];
    let n = 0;
    const mine = r.rv ? r.rv.lSt : NaN;
    for (let k = 0; k < q; k++) {
      const o = byCourse[k].rv ? byCourse[k].rv.lSt : NaN;
      if (o > mine + 0.01) n++;
    }
    r.nInSlow = n;
  }
  const map = {};
  rows.forEach((r) => {
    map[r.bn] = r;
  });
  extras._l2race = { mode: mode, ok: ok, rows: map };
  return extras._l2race;
}

// ── 1 組ぶんの項目（L2_NB 個）と、その艇の組（展示の有無・コース）──────────────
//   helpers 引数で global 依存（pf / getRacerCourseWinRate / formDB 等）を受け取り、ピュア性を保ちつつテスト可能に。
//   extras が無い（古い呼び方）時は、その艇 1 艇だけのレースとして下ごしらえする（集計は読めるが、隣の艇の項目は 0）。
function buildL2Base(boat, preview, weather, etRank, stRank, sid, helpers, extras) {
  const h = helpers || {};
  const pf = h.pf || ((v) => parseFloat(v) || 0);
  const bn = boat.racer_boat_number;
  const ex = extras || { allBoats: [boat], previewBoats: preview ? { [String(bn)]: preview } : {} };
  const race = _l2RaceCtx(ex, h, sid);
  const me = race.rows[bn] || { bn: bn, frame: bn, course: bn, mode: race.mode, exd: NaN, exSt: NaN };
  const morning = race.mode === 1;
  // 朝（展示なし）は、展示・気象の値を見ない（届いている欄があっても。分析の朝の版と同じ入力にする）
  const myPv = morning ? {} : preview || {};
  const course = morning
    ? me.frame
    : preview && preview.racer_course_number != null
      ? preview.racer_course_number
      : me.course;
  const rid = boat.racer_number || 0;
  const racerCWR = h.getRacerCourseWinRate ? h.getRacerCourseWinRate(rid, course) : null;
  const stadCWR = h.getStadiumCourseWinRate ? h.getStadiumCourseWinRate(String(sid), course) : 0;
  const st = myPv.racer_start_timing != null ? pf(myPv.racer_start_timing) : 99;
  // v1 は racer_tilt_adjustment、v2 fixture は racer_tilt → 両対応
  const tilt = myPv.racer_tilt_adjustment != null ? pf(myPv.racer_tilt_adjustment) : pf(myPv.racer_tilt);
  const form = h.getRacerForm ? h.getRacerForm(rid) : null;

  const ctx = {
    boat,
    preview: morning ? null : preview,
    weather: morning ? null : weather,
    etRank: morning ? 5 : etRank,
    stRank: morning ? 5 : stRank,
    sid,
    course,
    rid,
    racerCWR,
    stadCWR,
    myPv,
    st,
    tilt,
    form,
    pf,
    helpers: h,
    extras: ex,
    me,
  };
  const x = new Array(FEATURE_PIPELINE.length);
  for (let i = 0; i < FEATURE_PIPELINE.length; i++) {
    const v = FEATURE_PIPELINE[i].fn(ctx);
    x[i] = Number.isFinite(v) ? v : 0;
  }
  return { mode: race.mode, course: course, x: x };
}

// 1 組ぶんの項目 → 1 艇ぶんの特徴量（L2_DIM 個。その艇の組の所だけに値が入る）
function l2Expand(base) {
  const out = new Array(L2_DIM).fill(0);
  const c = base.course >= 1 && base.course <= 6 ? base.course : 1;
  out[0] = 1;
  out[1] = base.mode === 1 ? 1 : 0;
  out[3] = c / 6;
  const off = L2_HEAD + ((base.mode === 1 ? 6 : 0) + (c - 1)) * L2_NB;
  for (let i = 0; i < L2_NB; i++) out[off + i] = base.x[i];
  return out;
}

// 1 艇ぶんの特徴量 → { mode, course, x: その艇の組の項目 L2_NB 個 }（道具と検査が使う）
function l2BaseOf(feat) {
  const c = Math.round((feat[3] || 0) * 6);
  const mode = feat[1] ? 1 : 0;
  const off = L2_HEAD + (mode * 6 + (c - 1)) * L2_NB;
  return { mode: mode, course: c, x: Array.prototype.slice.call(feat, off, off + L2_NB) };
}

// ── 主エントリ ─────
function buildL2Features(boat, preview, weather, etRank, stRank, sid, helpers, extras) {
  return l2Expand(buildL2Base(boat, preview, weather, etRank, stRank, sid, helpers, extras));
}

// ── globalThis export（IIFE bundle 後にレガシ getL2Features を上書き）─
globalThis.FEATURE_VERSION = FEATURE_VERSION;
globalThis.FEATURE_DIM_FEATURES = FEATURE_DIM_FEATURES;
globalThis.FEATURE_PIPELINE = FEATURE_PIPELINE;
globalThis.L2_HEAD = L2_HEAD;
globalThis.L2_NB = L2_NB;
globalThis.L2_DIM = L2_DIM;
globalThis.buildL2Base = buildL2Base;
globalThis.buildL2Features = buildL2Features;
globalThis.l2Expand = l2Expand;
globalThis.l2BaseOf = l2BaseOf;

function _l2Helpers() {
  return {
    pf: typeof globalThis.pf === 'function' ? globalThis.pf : null,
    getRacerCourseWinRate: globalThis.getRacerCourseWinRate,
    getStadiumCourseWinRate: globalThis.getStadiumCourseWinRate,
    getRacerForm: globalThis.getRacerForm,
    pairwiseScore: globalThis.pairwiseScore,
    classifyTidePhase: globalThis.classifyTidePhase,
    tideData: globalThis.tideData,
    racerDB: globalThis.racerDB,
    windLogRatio: globalThis.windLogRatio,
  };
}

// 後方互換: 既存 getL2Features をパイプライン経由に切替
//   helpers 引数がない呼出（既存 app.js から）は global の関数を自動 lookup
//   extras 引数 (7th): 1 レースで 1 つ作って、全艇で同じものを渡す（_l2RaceCtx がレースの下ごしらえを覚える）
globalThis.getL2Features = function (boat, preview, weather, etRank, stRank, sid, extras) {
  return buildL2Features(boat, preview, weather, etRank, stRank, sid, _l2Helpers(), extras);
};
// その艇の組・コース・1 組ぶんの項目（道具 scripts/fit_l2_weights.mjs が使う）
globalThis.getL2Base = function (boat, preview, weather, etRank, stRank, sid, extras) {
  return buildL2Base(boat, preview, weather, etRank, stRank, sid, _l2Helpers(), extras);
};
