#!/usr/bin/env node
// =============================================================================
// build.mjs — BoatRace Oracle ビルドスクリプト (PC-7b → PE-4 Step 2)
//
// 段階導入計画 (build/README.md §段階導入):
//   Step 1: 構文検証のみ（実装済）
//   Step 2: src/utils/safe_storage.js を IIFE bundle → marker 領域に注入  ← 現状ここ
//   Step 3: src/predictor/* も同様に
//   Step 4: src/ui/* も同様に
//   Step 5: CSP nonce 自動付与 + 'unsafe-inline' 撤去
//
// 動作:
//   - src/utils/safe_storage.js を esbuild で IIFE bundle
//   - index.html の <!-- BUILD:SAFE_STORAGE:START/END --> 間に注入
//   - その後、構文検証 + ハッシュ表示
//   - --check モード: 注入後の差分が無いことを確認（CI で再現性ガード）
//
// 使い方:
//   cd build && npm install && npm run build           # 実ビルド
//   cd build && npm run build -- --check               # CI 再現性チェック
// =============================================================================

import { readFile, writeFile, unlink, mkdtemp } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { build as esbuild } from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const SRC = resolve(ROOT, 'src');
const CHECK_MODE = process.argv.includes('--check');

async function sha256(path) {
  const buf = await readFile(path);
  return createHash('sha256').update(buf).digest('hex');
}

async function bundleModule(entry) {
  const result = await esbuild({
    entryPoints: [entry],
    bundle: true,
    format: 'iife',
    target: 'es2020',
    legalComments: 'none',
    minify: false,
    minifyWhitespace: false,
    minifyIdentifiers: false,
    minifySyntax: false,
    write: false,
  });
  if (result.outputFiles.length !== 1) {
    throw new Error('esbuild produced ' + result.outputFiles.length + ' outputs');
  }
  return result.outputFiles[0].text;
}

function injectBundle(html, marker, bundle) {
  const startTag = '/* BUILD:' + marker + ':START */';
  const endTag = '/* BUILD:' + marker + ':END */';
  const start = html.indexOf(startTag);
  const end = html.indexOf(endTag);
  if (start < 0 || end < 0) {
    throw new Error('marker not found: ' + marker);
  }
  // START マーカー直後の改行から END マーカーまでを bundle に置換
  const startLineEnd = html.indexOf('\n', start + startTag.length);
  if (startLineEnd < 0) throw new Error('no newline after START marker: ' + marker);
  const before = html.slice(0, startLineEnd + 1);
  const after = html.slice(end);
  // 注意: bundle の "use strict" は IIFE 外なのでそのまま挿入してよい
  return before + bundle + '\n' + after;
}

async function checkJsSyntax(html) {
  const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
    .map(m => m[1]).join('\n;\n');
  const tmp = await mkdtemp(join(tmpdir(), 'br-build-'));
  const path = join(tmp, 'inline.js');
  await writeFile(path, scripts);
  return new Promise((res) => {
    const proc = spawn('node', ['--check', path], { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    proc.stderr.on('data', d => err += d);
    proc.on('exit', async (code) => {
      try { await unlink(path); } catch (_) {}
      res({ ok: code === 0, err });
    });
  });
}

async function checkOther(path) {
  return new Promise((res) => {
    const proc = spawn('node', ['--check', path], { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    proc.stderr.on('data', d => err += d);
    proc.on('exit', code => res({ ok: code === 0, err }));
  });
}

async function main() {
  console.log('=== BoatRace Oracle Build (PE-5: assets/app.js target) ===\n');

  const indexPath = resolve(ROOT, 'index.html');
  const appJsPath = resolve(ROOT, 'assets/app.js');
  const swPath = resolve(ROOT, 'sw.js');
  const manifestPath = resolve(ROOT, 'manifest.json');

  // 1) PE-4 + PE-10: 全モジュールを IIFE bundle してマーカー領域に注入
  // main thread bundle 群 (assets/app.js に注入)
  const modules = [
    { marker: 'SAFE_STORAGE', src: 'utils/safe_storage.js' },
    { marker: 'MATH',         src: 'utils/math.js' },
    { marker: 'FEATURES',     src: 'utils/features.js' },   // Epic 12
    { marker: 'IDB',          src: 'utils/idb_store.js' },  // Epic 13
    { marker: 'BANDIT',       src: 'utils/bandit.js' },     // Epic 15
    { marker: 'I18N',         src: 'utils/i18n.js' },       // Epic 16
    { marker: 'DP_GRADIENT',  src: 'utils/dp_gradient.js' },// Epic 21
    { marker: 'CAPABILITIES', src: 'capabilities.js' },     // Clearwing Phase 1
    { marker: 'DISCOVERY_OPENAPI', src: 'discovery/openapi_client.js' }, // Clearwing Phase 2b
    { marker: 'ANALYSIS_BACKTEST', src: 'analysis/backtest.js' },        // Clearwing Phase 2c
    { marker: 'REPORTING_STATUS_BANNER', src: 'reporting/status_banner.js' }, // Clearwing Phase 2d
    { marker: 'REPORTING_DEGRADED_BANNER', src: 'reporting/degraded_banner.js' }, // PR-6 (2026-07-26): データ縮退バナー
    { marker: 'CONTEXT_DOMAIN', src: 'context/domain_constants.js' },         // Clearwing Phase 2e
    { marker: 'ANALYSIS_WIND_TABLE', src: 'analysis/wind_table.js' }, // 2026-11-29: 風による 1 着率の変化の表（自動生成。採点に足す）
    { marker: 'ANALYSIS_FORM_STATE', src: 'analysis/form_state.js' }, // 2026-12-01: 選手・モーター・場の成績の集計（全データ。特徴量が読む）
    { marker: 'ANALYSIS_SCORE_HELPERS', src: 'analysis/score_helpers.js' },   // A-05 (2026-07-26): scoreBoatV2 補正ヘルパを src 化
    { marker: 'ANALYSIS_SCORE_BOAT', src: 'analysis/score_boat.js' },         // Phase 2 完遂 (scoreBoatV2)
    { marker: 'ANALYSIS_CALIBRATION', src: 'analysis/calibration.js' },       // Phase 2 完遂続き (Platt + featureStats)
    { marker: 'ANALYSIS_GBDT_RUNTIME', src: 'analysis/gbdt_runtime.js' },     // Tier 3 (2026-05-24) GBDT 評価ランタイム
    { marker: 'REPORTING_STATS_PAGE', src: 'reporting/stats_page.js' },       // Phase 2 完遂続き (renderStats + renderStatsChart)
    { marker: 'REPORTING_DAILY_STATS', src: 'reporting/daily_stats_page.js' }, // 2026-07-19 日別成績ページ
    { marker: 'ANALYSIS_BET_GENERATION', src: 'analysis/bet_generation.js' },      // PR-2 (2026-07-26): 買い目生成を src 化
    { marker: 'ANALYSIS_L2_WEIGHTS', src: 'analysis/l2_weights.js' },              // 2026-12-01: L2 の重みと 2 着・3 着の表（自動生成）
    { marker: 'ANALYSIS_PREDICT_SCENARIOS', src: 'analysis/predict_scenarios.js' }, // Phase 2 完遂続き (シナリオ + 進入予想)
    { marker: 'ANALYSIS_PREDICT_RACE', src: 'analysis/predict_race.js' },     // Phase 2 完遂続き (predictRace 本体)
    { marker: 'ANALYSIS_PREDICT_PROGRAM', src: 'analysis/predict_program.js' }, // Phase 2 完遂続き (番組予想)
    { marker: 'ANALYSIS_L2_FEATURES', src: 'analysis/l2_features.js' },       // Phase 2 完遂続き (scoreBoatV2 helpers + L2)
    { marker: 'ANALYSIS_LEARNING', src: 'analysis/learning.js' },             // Phase 2 完遂続編 (learnFromResults)
    { marker: 'REPORTING_PAGE_ROUTER', src: 'reporting/page_router.js' },     // Phase 2 完遂続編 (showPage)
    { marker: 'REPORTING_STADIUM_PAGES', src: 'reporting/stadium_pages.js' }, // Phase 2 完遂続編 (renderStadiums + openStadium)
    { marker: 'REPORTING_SOON_STRIP', src: 'reporting/soon_strip.js' }, // 2026-11-20: TOP まもなく締切 (rest bundle)
    { marker: 'REPORTING_SITE_LINKS', src: 'reporting/venue_site.js' }, // 2026-12-24: 各場のサイトへのリンク (rest bundle)
    { marker: 'REPORTING_STADIUM_DAY', src: 'reporting/stadium_day.js' }, // 2026-11-20: TOP 何日目/最終日/中止 (rest bundle)
    { marker: 'REPORTING_RACE_NAME', src: 'reporting/race_name.js' }, // 2026-11-29: レース名（予選 / 準優勝戦 / 優勝戦 …）の表示 (rest bundle)
    { marker: 'REPORTING_STADIUM_RESULTS', src: 'reporting/stadium_results.js' }, // マクール風 結果一覧ビュー (rest bundle)
    { marker: 'REPORTING_RACER_FAV', src: 'reporting/racer_fav.js' }, // 2026-11-25: お気に入り選手 + TOP の出走帯 (rest bundle)
    { marker: 'DISCOVERY_TOMORROW', src: 'discovery/tomorrow_loader.js' }, // 2026-11-26: 翌日の出走の取得 (rest bundle)
    { marker: 'DISCOVERY_ORIGIN_HEALTH', src: 'discovery/origin_health.js' }, // 2026-11-29: 配信元（このサイト）が応答しているかの確認 (rest bundle)
    { marker: 'REPORTING_FAV_NOTIFY', src: 'reporting/fav_notify.js' }, // 2026-11-26: お気に入り選手の締切前通知 (rest bundle)
    { marker: 'DISCOVERY_PUSH_CLIENT', src: 'discovery/push_client.js' }, // 2026-11-27: Web Push の登録口との通信 (rest bundle)
    { marker: 'REPORTING_FAV_PUSH', src: 'reporting/fav_push.js' }, // 2026-11-27: 閉じている間も届く締切前通知 (rest bundle)
    { marker: 'DISCOVERY_RACER_PROFILES', src: 'discovery/racer_profiles_loader.js' }, // 2026-11-25: 選手プロフィールの取得 (rest-racer)
    { marker: 'REPORTING_RACER_PAGE', src: 'reporting/racer_page.js' },     // 2026-11-25: 選手一覧・検索 (rest-racer)
    { marker: 'REPORTING_RACER_DETAIL', src: 'reporting/racer_detail.js' }, // 2026-11-25: 選手詳細 (rest-racer)
    { marker: 'REPORTING_RACE_DETAIL', src: 'reporting/race_detail.js' },     // Phase 2 完遂続編 (openRace orchestrator)
    { marker: 'DISCOVERY_RACER_STATS', src: 'discovery/racer_stats_loader.js' }, // 2026-11-20: 長期集計の取得 (rest-detail)
    { marker: 'DISCOVERY_VENUE_TRAITS', src: 'discovery/venue_traits_loader.js' }, // 2026-11-29: 場の特徴の取得 (rest-detail)
    { marker: 'REPORTING_VENUE_TRAITS', src: 'reporting/venue_traits.js' }, // 2026-11-29: 場の特徴の表示 (rest-detail)
    { marker: 'DISCOVERY_SERIES_POINTS', src: 'discovery/series_points_loader.js' }, // 2026-12-16: 得点率（公式）の取得 (rest-detail)
    { marker: 'REPORTING_SERIES_POINTS', src: 'reporting/series_points.js' }, // 2026-12-16: 得点率（公式）の表示 (rest-detail)
    { marker: 'REPORTING_RACE_DETAIL_BOATS', src: 'reporting/race_detail_boats.js' },           // Phase 2 完遂続編 (boats card)
    { marker: 'REPORTING_RACE_DETAIL_PREDICTION', src: 'reporting/race_detail_prediction.js' }, // Phase 2 完遂続編 (番組 + 直前予想)
    { marker: 'REPORTING_RACE_DETAIL_BETS', src: 'reporting/race_detail_bets.js' },             // Phase 2 完遂続編 (買い目 + 穴予想)
    { marker: 'REPORTING_RACE_DETAIL_REASON', src: 'reporting/race_detail_reason.js' },         // 2026-12-17: 予想の根拠 (rest-detail)
    { marker: 'REPORTING_LAB_PICKS', src: 'reporting/lab_picks.js' },                           // 2026-12-15: 裏ページで選んだ買い方 (rest-detail)
  ];
  // Worker bundle 群 (assets/worker_predictor.js に注入)
  const workerModules = [
    { marker: 'CAPABILITIES_WORKER', src: 'capabilities-worker.js' }, // Clearwing Phase 2
  ];

  // Phase 2 完遂続編 (Clearwing): Worker twin sync auto-generation。
  //   src/utils/math.js + src/analysis/* を concat + esbuild bundle して worker_predictor.js の
  //   BUILD:WORKER_TWIN_SYNCED マーカー領域に注入する。
  //   従来は手動コピー → twin sync test で divergence 検出だったが、
  //   本機構で物理的に divergence が起きない (auto-gen)。
  //
  //   excludeFunctions: worker context で不要な main thread 専用関数を bundle 後に strip
  //     (predictRaceAsync は _getAppWorker を呼ぶため worker では動かない)
  async function generateWorkerTwinSynced() {
    // 結合順: math (依存なし) → calibration (math 参照) → l2_features (calibration 参照)
    //         → score_boat (l2_features 参照) → predict_scenarios → predict_race
    // 2026-05-24 v2: utils/features.js を末尾に追加。
    //   l2_features.js の inline getL2Features は dead code (本流は
    //   features.js の FEATURE_PIPELINE)。worker context でも同じく
    //   features.js が globalThis.getL2Features を上書きすることで、
    //   12→24 dim 拡張時に worker 側を二重メンテせず済む。
    const sources = [
      'utils/math.js',
      'analysis/calibration.js',
      'analysis/gbdt_runtime.js', // Tier 3 (2026-05-24): GBDT runtime
      'analysis/l2_features.js',
      'analysis/wind_table.js', // 2026-11-29: 風の表（score_helpers の windScoreDelta が引く）
      'analysis/form_state.js', // 2026-12-01: 成績の集計を読む関数（features.js が使う）
      'analysis/score_helpers.js', // A-05: scoreBoatV2 補正ヘルパ (手動コピー撲滅)
      'analysis/score_boat.js',
      'analysis/predict_scenarios.js',
      'analysis/bet_generation.js', // PR-2: 買い目生成 twin（手動コピー撲滅）
      'analysis/l2_weights.js', // 2026-12-01: 重み（worker の L2_INIT_WEIGHTS に入れる）
      'analysis/predict_race.js',
      'utils/features.js', // ← v2: pipeline override (must be last)
    ];
    let concatenated = '';
    for (const rel of sources) {
      const txt = await readFile(resolve(SRC, rel), 'utf8');
      concatenated += '\n// ===== ' + rel + ' =====\n' + txt + '\n';
    }
    // esbuild で bundle (concat 済なので bundle:false でも OK だが、minify を後段で実施)
    const result = await esbuild({
      stdin: { contents: concatenated, sourcefile: 'twin_synced.js', loader: 'js' },
      bundle: false,
      format: 'iife',
      target: 'es2020',
      legalComments: 'none',
      minify: false,
      write: false,
    });
    let bundled = result.outputFiles[0].text;
    // predictRaceAsync は worker 不要 → 関数定義と globalThis export を strip
    bundled = stripFunction(bundled, 'predictRaceAsync');
    bundled = bundled.replace(/^.*globalThis\.predictRaceAsync\s*=\s*predictRaceAsync;.*$/m, '');
    return bundled;
  }

  // 文字列内の `function NAME(...) { ... }` (brace 深度ベース) を 1 個削除
  function stripFunction(src, fnName) {
    const re = new RegExp('^(?:async\\s+)?function\\s+' + fnName + '\\s*\\(', 'm');
    const m = re.exec(src);
    if (!m) return src;
    let i = src.indexOf('{', m.index + m[0].length);
    if (i < 0) return src;
    let depth = 0, inStr = null, inLineC = false, inBlockC = false, inTpl = false;
    let j = i;
    while (j < src.length) {
      const ch = src[j], nxt = j + 1 < src.length ? src[j + 1] : '';
      if (inLineC) { if (ch === '\n') inLineC = false; }
      else if (inBlockC) { if (ch === '*' && nxt === '/') { inBlockC = false; j++; } }
      else if (inStr) { if (ch === '\\') j++; else if (ch === inStr) inStr = null; }
      else if (inTpl) { if (ch === '\\') j++; else if (ch === '`') inTpl = false; }
      else {
        if (ch === '/' && nxt === '/') { inLineC = true; j++; }
        else if (ch === '/' && nxt === '*') { inBlockC = true; j++; }
        else if (ch === "'" || ch === '"') inStr = ch;
        else if (ch === '`') inTpl = true;
        else if (ch === '{') depth++;
        else if (ch === '}') { depth--; if (depth === 0) { return src.slice(0, m.index) + src.slice(j + 1); } }
      }
      j++;
    }
    return src;
  }

  // 2026-11-19: worker が参照する定数を assets/app.js から自動転記する。
  //   従来は worker_predictor.js に手作業でコピーしており、
  //     - 7 個（DEFAULT_ENTRY_BY_STADIUM / CLASS_COURSE_MULT など）がコピー漏れで
  //       predict が毎回 ReferenceError → main thread fallback、
  //     - L2_INIT_WEIGHTS[3]（FA-3 で -4 → 0）と STADIUM_WIND_PROFILE（4 場 → 全場）が
  //       main から乖離、
  //   していた。app.js のトップレベル `var NAME = ...;` を文字列のまま抜き出し、
  //   app.js 内の出現順に並べて BUILD:WORKER_SHARED_CONSTANTS 領域へ注入する。
  //   見つからない名前があれば build を失敗させる（黙って欠落させない）。
  const WORKER_SHARED_CONSTANTS = [
    'COURSE_WIN_RATE', 'COURSE_MULTIPLIER', 'ET_COURSE_DECAY', 'DEFAULT_COURSE_TECHNIQUE',
    'L2_INIT_WEIGHTS', 'L2_BIAS', 'L2_LR0', 'L2_LR_TAU', 'L2_LAMBDA', 'L2_KEY_LIMIT',
    'FEATURE_DIM', 'COURSE_LOG_PRIOR', 'L1_TEMPERATURE', 'L1_COURSE_PRIOR_WEIGHT', 'MODEL_VERSION', 'TUNING',
    'SCENARIO_PRIORS_BY_GRADE', 'SCENARIO_DIST',
    'HEAD_WIND_DIRS', 'TAIL_WIND_DIRS', 'TIDE_COURSE_BIAS',
    'DEFAULT_ENTRY_BY_STADIUM', 'GLOBAL_DEFAULT_ENTRY', 'ST_CLASS_BASELINE', 'CLASS_COURSE_MULT',
  ];

  // 行頭の `var NAME =` から、括弧の外に出た最初の `;` までを返す（文字列 / コメント考慮）
  function extractTopLevelVar(src, name) {
    const re = new RegExp('^var ' + name + '\\s*=', 'm');
    const m = re.exec(src);
    if (!m) return null;
    let depth = 0, inStr = null, inLineC = false, inBlockC = false, inTpl = false;
    for (let j = m.index + m[0].length; j < src.length; j++) {
      const ch = src[j], nxt = j + 1 < src.length ? src[j + 1] : '';
      if (inLineC) { if (ch === '\n') inLineC = false; }
      else if (inBlockC) { if (ch === '*' && nxt === '/') { inBlockC = false; j++; } }
      else if (inStr) { if (ch === '\\') j++; else if (ch === inStr) inStr = null; }
      else if (inTpl) { if (ch === '\\') j++; else if (ch === '`') inTpl = false; }
      else if (ch === '/' && nxt === '/') { inLineC = true; j++; }
      else if (ch === '/' && nxt === '*') { inBlockC = true; j++; }
      else if (ch === "'" || ch === '"') inStr = ch;
      else if (ch === '`') inTpl = true;
      else if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') depth--;
      else if (ch === ';' && depth === 0) return { index: m.index, text: src.slice(m.index, j + 1) };
    }
    return null;
  }

  async function generateWorkerSharedConstants() {
    const app = await readFile(appJsPath, 'utf8');
    const found = [];
    for (const name of WORKER_SHARED_CONSTANTS) {
      const hit = extractTopLevelVar(app, name);
      if (!hit) throw new Error('WORKER_SHARED_CONSTANTS: assets/app.js にトップレベル `var ' + name + ' =` が無い');
      found.push(hit);
    }
    found.sort((a, b) => a.index - b.index); // app.js 内の定義順（相互参照の順序を保つ）
    return '// 自動生成: assets/app.js から転記（build/build.mjs の WORKER_SHARED_CONSTANTS）。手で編集しない。\n'
      + found.map((h) => h.text).join('\n');
  }

  async function applyInjections(targetPath, mods, label){
    const before = await readFile(targetPath, 'utf8');
    let current = before;
    for (const m of mods) {
      console.log('[bundle] src/' + m.src + ' ...');
      const code = await bundleModule(resolve(SRC, m.src));
      console.log('  -> ' + code.length + ' chars (marker: ' + m.marker + ')');
      current = injectBundle(current, m.marker, code);
    }
    if (targetPath.endsWith('worker_predictor.js')) {
      console.log('[bundle] WORKER_SHARED_CONSTANTS (assets/app.js から ' + WORKER_SHARED_CONSTANTS.length + ' 定数を転記)');
      current = injectBundle(current, 'WORKER_SHARED_CONSTANTS', await generateWorkerSharedConstants());
    }
    // Phase 2 完遂続編: worker_predictor.js のみ WORKER_TWIN_SYNCED auto-gen を注入
    if (targetPath.endsWith('worker_predictor.js') && current.indexOf('/* BUILD:WORKER_TWIN_SYNCED:START */') >= 0) {
      console.log('[bundle] WORKER_TWIN_SYNCED (auto-gen from src/utils + src/analysis)');
      const twinBundle = await generateWorkerTwinSynced();
      console.log('  -> ' + twinBundle.length + ' chars (marker: WORKER_TWIN_SYNCED)');
      current = injectBundle(current, 'WORKER_TWIN_SYNCED', twinBundle);
    }
    if (CHECK_MODE) {
      if (before !== current) {
        console.error('[check] ' + label + ' differs from build output. Run "npm run build" and commit.');
        process.exit(1);
      }
      console.log('[check] ' + label + ' matches build output ✓');
    } else if (before !== current) {
      await writeFile(targetPath, current);
      console.log('[write] ' + label + ' updated');
    } else {
      console.log('[no-op] ' + label + ' already up-to-date');
    }
  }

  await applyInjections(appJsPath, modules, 'assets/app.js');
  const workerPredPath = resolve(ROOT, 'assets/worker_predictor.js');
  await applyInjections(workerPredPath, workerModules, 'assets/worker_predictor.js');

  // 2b) PE-6 + PI-3: minify を 3 ファイル (app + critical + rest) で実行
  //         配信物のみ最小化、tests / debug は ソース版を参照
  async function minifyFile(srcPath, outPath, label){
    const r = await esbuild({
      entryPoints: [srcPath],
      bundle: false,
      minify: true,
      target: 'es2020',
      legalComments: 'none',
      sourcemap: false,
      write: false,
    });
    const before = await readFile(outPath, 'utf8').catch(() => '');
    const after = r.outputFiles[0].text;
    const srcSize = (await readFile(srcPath, 'utf8')).length;
    const ratio = ((1 - after.length / srcSize) * 100).toFixed(1);
    if (CHECK_MODE) {
      if (before !== after) {
        console.error('[check] ' + label + ' differs from build output');
        process.exit(1);
      }
      console.log('[check] ' + label + ' matches build output ✓');
    } else if (before !== after) {
      await writeFile(outPath, after);
      console.log('[write] ' + label + ' updated (' + srcSize + ' → ' +
                  after.length + ' chars, -' + ratio + '%)');
    } else {
      console.log('[no-op] ' + label + ' already up-to-date');
    }
  }

  await minifyFile(appJsPath, resolve(ROOT, 'assets/app.min.js'), 'assets/app.min.js');
  // PI-3: split bundle (auto-generated by scripts/split_app.py)
  // Phase 2 完遂続編: app-rest-stats.js + app-rest-detail.js (lazy sub-chunks)
  const criticalSrc = resolve(ROOT, 'assets/app-critical.js');
  const restSrc = resolve(ROOT, 'assets/app-rest.js');
  const restStatsSrc = resolve(ROOT, 'assets/app-rest-stats.js');
  const restDetailSrc = resolve(ROOT, 'assets/app-rest-detail.js');
  const restRacerSrc = resolve(ROOT, 'assets/app-rest-racer.js');
  if (await readFile(criticalSrc, 'utf8').then(()=>true).catch(()=>false)){
    await minifyFile(criticalSrc, resolve(ROOT, 'assets/app-critical.min.js'), 'assets/app-critical.min.js');
  }
  if (await readFile(restSrc, 'utf8').then(()=>true).catch(()=>false)){
    await minifyFile(restSrc, resolve(ROOT, 'assets/app-rest.min.js'), 'assets/app-rest.min.js');
  }
  if (await readFile(restStatsSrc, 'utf8').then(()=>true).catch(()=>false)){
    await minifyFile(restStatsSrc, resolve(ROOT, 'assets/app-rest-stats.min.js'), 'assets/app-rest-stats.min.js');
  }
  if (await readFile(restDetailSrc, 'utf8').then(()=>true).catch(()=>false)){
    await minifyFile(restDetailSrc, resolve(ROOT, 'assets/app-rest-detail.min.js'), 'assets/app-rest-detail.min.js');
  }
  if (await readFile(restRacerSrc, 'utf8').then(()=>true).catch(()=>false)){
    await minifyFile(restRacerSrc, resolve(ROOT, 'assets/app-rest-racer.min.js'), 'assets/app-rest-racer.min.js');
  }

  // P1-Q3: Bundle size budget — 配信物が予算を超えたら fail / warn
  //   critical は LCP に直結するため hard fail、それ以外は warn 留め。
  //   超過時は CI が PR を block して退行を防ぐ。
  //
  // Epic 1-28g 完了時点 (critical=75.4KB / rest=116KB / worker=59KB)
  //   Epic 28x で診断ロジック / IDB migration polling / TOP10 等の保険コード追加で +1KB
  //
  // Clearwing Phase 完了時点で rest = 134.2KB。旧 125KB warn は時代遅れ
  // (Phase 2 で discovery / analysis / reporting / context / scoreBoatV2 を
  //  REST_ONLY bundle として注入したため rest の絶対サイズが微増)。
  // 新 140000 warn は「現状 + 5KB 余裕」で設定し、本格的な圧縮は次フェーズで:
  //   - app-rest を core / stats / settings の 3 chunk に分割 (lazy load)
  //   - i18n table を別 chunk
  //   - worker_predictor を必要時のみ register (現状は startup 直後 register)
  //  詳細は docs/architecture.md § 5 ビルドパイプライン参照。
  const BUDGETS = [
    // rt-fix2 (2026-06-11): 96000 → 98000。オッズ巻き戻りガード + 展示退行防止マージ +
    //   poll 後のページ再描画 (P0-A/B/D) を 90 秒 poll (critical) に追加した分 (+1.2KB)。
    // rt-fix3 (2026-06-27): 98000 → 99500。鮮度バッジのデータ世代基準化 (P0-4) +
    //   stale 自動復旧 (P0-5) + Worker 死活検知 (P0-6) + オンデマンドオッズ全レース化 (P0-1)
    //   を critical に追加 (実測 +1.3KB)。LCP 影響は ~99KB に対し 0.1% 未満で無視可能。
    // 2026-07-19: 99500 → 99800。日別成績ページの routing (showPage 'daily' 分岐 +
    //   stats chunk 共通ヘルパ化、実測 +219B)。render 本体は stats sub-chunk 行きで
    //   critical には routing のみ。
    // 2026-08-11: 99800 → 100000。多視点監査で見つかった boot 必須の正しさ修正
    //   (schema v4 migration = L2 の courseNorm 重みリセット、savePrediction の
    //   look-ahead leakage 対策) を critical に追加した分 (実測 +110B)。
    //   移せるもの (updateDBFromResults の適用済キー) は rest へ退避済み。
    //   ~100KB に対し 0.1% で LCP 影響は無視可能。安易な引き上げを避けるため、
    //   次に超過したら「rest へ移す」を先に検討すること。
    { path: 'assets/app-critical.min.js', max: 100000, level: 'fail' },   // v2 (24 dim) features 含む
    { path: 'assets/app-rest.min.js',     max: 100000, level: 'warn' },   // detail chunk 分離後 (~95KB)
    // 2026-07-19: 20000 → 27000。日別成績ページ (calcDailyStats + renderDailyStats +
    //   複合チャート ~6KB) を stats sub-chunk に追加 (lazy load、起動 TBT に影響なし)。
    { path: 'assets/app-rest-stats.min.js',  max: 27000, level: 'warn' },  // 成績 + バックテスト + 日別 sub-chunk
    { path: 'assets/app-rest-detail.min.js', max: 30000, level: 'warn' },  // レース詳細 sub-chunk
    // 2026-11-25: 選手ページ（一覧・検索・詳細）。選手ページを開いた時だけ読む（起動 TBT に影響なし）。
    //   第 1 段階 21.3KB → 第 2 段階（追加プロフィール・今後の出場予定・過去 3 節・現在 / 来期の級）で 30.6KB。
    //   第 1 段階で見込んだ 26000 では足りなかったので 32000 に（見込み違い。実寸に合わせた）。
    { path: 'assets/app-rest-racer.min.js',  max: 40000, level: 'warn' },  // 選手ページ sub-chunk（2026-11-26: 第 3 段階の出走ログ等で 32000 → 40000。選手ページを開いた時だけ読む）
    { path: 'assets/worker_predictor.js', max: 90000,  level: 'warn' },   // v2 24-dim + features.js bundle 後 (~85KB)
  ];
  let budgetFail = false;
  for (const b of BUDGETS) {
    const buf = await readFile(resolve(ROOT, b.path)).catch(()=>null);
    if (!buf){ console.warn('[budget] missing ' + b.path); continue; }
    const size = buf.length;
    const pct = ((size / b.max) * 100).toFixed(1);
    if (size > b.max){
      const tag = b.level === 'fail' ? '[budget FAIL]' : '[budget WARN]';
      console.error(tag + ' ' + b.path + ' = ' + size + 'B > ' + b.max + 'B (' + pct + '%)');
      if (b.level === 'fail') budgetFail = true;
    } else {
      console.log('[budget OK] ' + b.path + ' = ' + size + 'B / ' + b.max + 'B (' + pct + '%)');
    }
  }
  if (budgetFail && CHECK_MODE){
    console.error('[budget] critical bundle exceeded budget — failing CI');
    process.exit(1);
  }

  // Epic 10: inline onclick 計測（Phase 2 移行までに削減すべき箇所を可視化）
  //   docs/CSP_MIGRATION_ROADMAP.md 参照
  try {
    const htmlForCsp = await readFile(indexPath, 'utf8');
    const onclickCount = (htmlForCsp.match(/\sonclick=/g) || []).length;
    // baseline = 静的 ~17 + prerender 開催場 24 = ~41 (Epic 10 計測時点)
    // Epic 19 で 0 達成。退行検知のため baseline は 50 のまま据え置き。
    const ONCLICK_BASELINE = 50;
    // Epic 23: inline style="" 計測（CSP Phase 4 削減進捗の監視）
    //   baseline = Epic 23 完了時点 (index.html 18 + app.js 103 = 121)
    //   Phase 4 後段で更に削減し、最終的に 0 + style-src 'unsafe-inline' 撤去を目指す。
    try {
      const appJsForCsp = await readFile(appJsPath, 'utf8');
      const styleCount = (htmlForCsp.match(/\sstyle="/g) || []).length
                       + (appJsForCsp.match(/\sstyle="/g) || []).length;
      const STYLE_BASELINE = 130;
      const styleTag = styleCount <= STYLE_BASELINE ? '[csp OK]' : '[csp WARN]';
      console.log(styleTag + ' inline style="" = ' + styleCount + ' (baseline ' + STYLE_BASELINE + ')');
    } catch(_){}
    const tag = onclickCount <= ONCLICK_BASELINE ? '[csp OK]' : '[csp WARN]';
    console.log(tag + ' index.html inline onclick = ' + onclickCount + ' (baseline ' + ONCLICK_BASELINE + ')');
    if (onclickCount > ONCLICK_BASELINE){
      console.warn('  → onclick が増えています。delegation 化を検討してください。');
    }
  } catch(_){}

  // Epic 10: nonce 生成 scaffold (Phase 3 で activate)
  //   今は使われない。CSP unsafe-inline 撤去時に index.html の <!-- CSP-NONCE-PLACEHOLDER -->
  //   と <script> タグへ注入する想定。
  //   const { randomBytes } = await import('node:crypto');
  //   const nonce = randomBytes(16).toString('base64');

  // Epic 27 / FA-6: critical bundle が「起動時に必ず実行される位置」で rest 関数を
  //   typeof guard なしに呼んでいないかを lint する。
  //   PJ Phase の致命バグ (var X = (function(){ ... restFn() ... })(); による silent halt)
  //   と同種の事故を build 時に止める。
  //
  //   FA-6 (2026-08-11): 旧実装は「行頭が非空白の行」ベースのヒューリスティックで、
  //   `^var` 除外と `^\s` 除外の両方に該当する当の PJ バグ形を構造的に見逃していた
  //   （= 再発防止 lint が防ぐべき再発パターンだけ検出できない状態）。
  //   acorn の AST による eager 到達性解析に置換した。詳細は build/lint_critical.mjs。
  try {
    const criticalSrcLint = await readFile(criticalSrc, 'utf8').catch(()=>null);
    if (criticalSrcLint){
      const { lintEagerRestCalls, collectMovedFns } = await import('./lint_critical.mjs');
      const trulyMoved = collectMovedFns(criticalSrcLint);
      let acorn = null;
      try { acorn = await import('acorn'); } catch(_){ acorn = null; }
      if (!acorn){
        console.error('[lint FAIL] acorn を解決できないため critical→rest 到達性 lint を実行できません');
        console.error('  対処: cd build && npm ci (acorn は build/package.json の devDependencies)');
        if (CHECK_MODE) process.exit(1);
      } else {
        const { violations, tryGuarded } = lintEagerRestCalls(criticalSrcLint, trulyMoved, acorn);
        const lintTag = violations.length === 0 ? '[lint OK]' : '[lint FAIL]';
        console.log(lintTag + ' critical→rest 起動時直接呼出 = ' + violations.length
          + ' (moved=' + trulyMoved.size + ', try 内=' + tryGuarded.length + ') [AST]');
        if (tryGuarded.length > 0){
          console.log('  参考: try/catch 内のため halt はしないが起動時に失敗する呼出:');
          for (const v of tryGuarded.slice(0, 10)){
            console.log('    L' + v.line + ' [' + v.fn + ']: ' + v.src);
          }
        }
        if (violations.length > 0){
          console.error('  以下は起動時に評価され、rest 未 load 時に ReferenceError で script 全体が halt します:');
          for (const v of violations){
            console.error('    L' + v.line + ' [' + v.fn + ']: ' + v.src);
          }
          console.error('  対処: typeof xxx === "function" の guard、または setTimeout / polling でラップしてください。');
          if (CHECK_MODE){
            console.error('[lint] critical→rest violation found — failing CI');
            process.exit(1);
          }
        }
      }
    }
  } catch(e){
    console.error('[lint FAIL] critical→rest lint が例外で中断: ' + (e && e.message));
    if (CHECK_MODE) process.exit(1);
  }

  // Path B (2026-05-16): SW VERSION と index.html の `?v=` を **自動同期**。
  //   旧運用: 手動で sw.js + index.html 4 箇所を bump → 漏れると stale 化
  //   新運用: ビルド成果物 (app-critical.min.js + app-rest.min.js) の sha256 短縮を
  //          VERSION 兼 `?v=` に注入。コンテンツが変われば VERSION も必ず変わる。
  try {
    const criticalBuf = await readFile(resolve(ROOT, 'assets/app-critical.min.js'));
    const restBuf = await readFile(resolve(ROOT, 'assets/app-rest.min.js'));
    // Phase 2 完遂続編: lazy sub-chunks も hash 計算に含めて更新検知
    const restStatsBuf = await readFile(resolve(ROOT, 'assets/app-rest-stats.min.js')).catch(() => Buffer.alloc(0));
    const restDetailBuf = await readFile(resolve(ROOT, 'assets/app-rest-detail.min.js')).catch(() => Buffer.alloc(0));
    const restRacerBuf = await readFile(resolve(ROOT, 'assets/app-rest-racer.min.js')).catch(() => Buffer.alloc(0));
    // 2026-12-08: 予測の Web Worker（worker.js / worker_predictor.js）と、前の版の JS の見張り役 (app-guard.min.js) も
    //   版に含める。従来はこの 3 つだけを直しても版が変わらず、端末は service worker の控えにある前の版を使い続けた。
    const extraBufs = await Promise.all(
      ['assets/worker.js', 'assets/worker_predictor.js', 'assets/app-guard.min.js'].map((f) =>
        readFile(resolve(ROOT, f)).catch(() => Buffer.alloc(0))
      )
    );
    const combined = Buffer.concat([criticalBuf, restBuf, restStatsBuf, restDetailBuf, restRacerBuf, ...extraBufs]);
    const newVer = createHash('sha256').update(combined).digest('hex').slice(0, 8);

    // sw.js の VERSION を上書き
    const swSrc = await readFile(swPath, 'utf8');
    const swNew = swSrc.replace(
      /(const VERSION\s*=\s*['"])br-oracle-[\w]+(['"])/,
      `$1br-oracle-${newVer}$2`
    );
    if (swNew !== swSrc) {
      if (CHECK_MODE) {
        console.error('[version FAIL] sw.js VERSION 自動同期が必要 — ローカルで cd build && node build.mjs を実行してから commit してください');
        process.exit(1);
      }
      await writeFile(swPath, swNew, 'utf8');
      console.log(`[write] sw.js VERSION → br-oracle-${newVer}`);
    } else {
      console.log(`[version OK] sw.js VERSION = br-oracle-${newVer}`);
    }

    // index.html の ?v=... (preload + script src 計 4 箇所) を上書き
    const htmlSrc = await readFile(indexPath, 'utf8');
    const htmlNew = htmlSrc.replace(
      /(assets\/app[\w-]*\.min\.js\?v=)[\w]+/g,
      `$1${newVer}`
    );
    if (htmlNew !== htmlSrc) {
      if (CHECK_MODE) {
        console.error('[version FAIL] index.html ?v= 自動同期が必要 — ローカルで cd build && node build.mjs を実行してから commit してください');
        process.exit(1);
      }
      await writeFile(indexPath, htmlNew, 'utf8');
      console.log(`[write] index.html ?v=${newVer}`);
    } else {
      console.log(`[version OK] index.html ?v=${newVer}`);
    }
  } catch (e) {
    console.warn('[version] auto-sync skipped:', e.message);
  }

  // 3) Hash report
  console.log('');
  console.log('[hash] index.html    SHA-256:', (await sha256(indexPath)).slice(0, 16) + '...');
  console.log('[hash] assets/app.js SHA-256:', (await sha256(appJsPath)).slice(0, 16) + '...');
  console.log('[hash] sw.js         SHA-256:', (await sha256(swPath)).slice(0, 16) + '...');
  console.log('[hash] manifest.json SHA-256:', (await sha256(manifestPath)).slice(0, 16) + '...');

  // 4) Syntax 検証 - assets/app.js (外部) と index.html の inline 両方
  console.log('');
  const appSyntax = await checkOther(appJsPath);
  if (appSyntax.ok) console.log('[syntax] assets/app.js OK');
  else { console.error('[syntax] assets/app.js FAILED:\n', appSyntax.err); process.exit(1); }
  const html = await readFile(indexPath, 'utf8');
  const syntax = await checkJsSyntax(html);
  if (syntax.ok) console.log('[syntax] inline <script> OK (none expected)');
  else { console.error('[syntax] inline FAILED:\n', syntax.err); process.exit(1); }

  try {
    JSON.parse(await readFile(manifestPath, 'utf8'));
    console.log('[syntax] manifest.json OK');
  } catch (e) {
    console.error('[syntax] manifest.json FAILED:', e.message);
    process.exit(1);
  }

  const swSyntax = await checkOther(swPath);
  if (swSyntax.ok) console.log('[syntax] sw.js OK');
  else { console.error('[syntax] sw.js FAILED:\n', swSyntax.err); process.exit(1); }

  console.log('');
  console.log('Build complete.');
}

main().catch((e) => { console.error(e); process.exit(1); });
