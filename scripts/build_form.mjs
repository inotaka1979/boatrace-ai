#!/usr/bin/env node
/**
 * 選手・モーター・場の成績の集計 (data/db/form.json) を作る・進める（2026-12-01）
 *
 *   # 最初から作る（上流の日別ファイルを置いた場所から。<up>/{programs,previews,results}/YYYYMMDD.json）
 *   node scripts/build_form.mjs --bootstrap --up <dir> [--from 20161001] --to 20261129 --out data/db/form.json
 *   # 進める（scripts/scrape_all.py が毎回呼ぶ）
 *   node scripts/build_form.mjs --update [--file data/db/form.json] [--data data] [--now <ISO の時刻>] [--max-days 40]
 *                               [--no-worker] [--no-upstream]
 *
 * 計算は scripts/form_update.js（足す側）と src/analysis/form_state.js（読む側・並び）。予想の特徴量
 * (src/utils/features.js) が、この集計を読む。経過と検証は docs/BACKTEST.md「全データの集計 (form)」。
 *
 * 進め方（--update）:
 *   - その日のデータは、3 つの取得元を合わせて作る（レースごとに、中身の多い行を採る）:
 *       上流 (openapi) の日別ファイル … 最後には全部そろうが、当日ぶんは夜でも埋まっていないことがある（2026-11-30 22:08 に結果 6/144）
 *       Worker の /api/{programs,previews,results} … 当日ぶんだけ。公式ページから取っているので、当日中にそろう
 *       リポジトリの data/{programs,results}/YYYYMMDD.json … 結果は 22 時台までの分（展示は形が違うので読まない）
 *   - 当日ぶんは 21 時（JST）以降の run で足す（朝の予想に、前の日の結果を入れるため。集計が 1 日遅れると、的中率の
 *     上がり幅が 1 割ほど減る）。足す前の値を p に控えるので、その日のレースの予想には混ざらない（formAsOf）。
 *   - 最後に足した日は、結果があとから増えたら足し直す（深夜のレース・上流の遅れ）。次の日を足したら、もう足し直さない。
 *     結果も展示も全部そろっている日は、取りに行かない。
 *   - 結果が半分に満たない日は待つ（翌日の 6 時を過ぎたら、ある分で足して進む。台風の日など、10 年で 6 日あった）。
 *     結果が 1 レースも無い日は、翌々日になるまで待つ。番組表がどこからも取れない日は、7 日待ってから飛ばす
 *     （取得元が止まっているだけの時に、その日を捨てないため。番組表の無い日・結果が 1 つも無い日は、10 年で 1 日も無かった）。
 *   - 書き出しは、進んだ時・足し直した時だけ。失敗しても、前のファイルはそのまま残す。
 *   - 取得は 1 件ずつ（1 日あたり 上流 3 件 + 当日なら Worker 3 件）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FU = require('./form_update.js');

export const UPSTREAM = 'https://boatraceopenapi.github.io/{kind}/v2/{yyyy}/{ymd}.json';
export const WORKER_API = 'https://boatrace-scrape-trigger.inotaka1979.workers.dev/api/{kind}';
export const KINDS = ['programs', 'previews', 'results'];
export const DEFAULT_FILE = path.join(__dirname, '..', 'data', 'db', 'form.json');
export const DEFAULT_DATA = path.join(__dirname, '..', 'data');
export const FIRST_DAY = '20161001';
export const EVENING_HOUR = 21; // 当日ぶんを足し始める時刻（JST）
export const LATE_HOUR = 6; // 翌日のこの時刻（JST）を過ぎたら、結果が少なくても、ある分で足して進む
export const MIN_RES_FRACTION = 0.5; // それまでは、結果のあるレースがこの割合に満たない日は待つ
export const GIVE_UP_DAYS = 7; // 番組表がどこからも取れない日は、この日数だけ待ってから飛ばす
export const EX_MARGIN = 0.05; // 足し直しの判定で「展示のあるレースが増えた・減った」とみなす幅（番組表のレース数に対する割合）

export function ymdAdd(ymd, days) {
  const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)));
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}
// 今日（JST）の日付と時（now = ミリ秒。無ければ今）
export function todayJst(now) {
  return new Date((now == null ? Date.now() : now) + 9 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, '');
}
export function hourJst(now) {
  return new Date((now == null ? Date.now() : now) + 9 * 3600 * 1000).getUTCHours();
}
function daysBetween(a, b) {
  const t = (s) => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8));
  return Math.round((t(b) - t(a)) / 86400000);
}
function rowsOf(json, kind) {
  const rows = json && typeof json === 'object' ? json[kind] : null;
  return Array.isArray(rows) ? rows : [];
}
const raceKey = (r) => r.race_stadium_number + '_' + r.race_number;
const dayOf = (r) => String((r && r.race_date) || '').replace(/-/g, '');
function boatsOf(row) {
  const b = row && row.boats;
  if (!b) return [];
  return Array.isArray(b)
    ? b.filter((x) => x && typeof x === 'object')
    : Object.values(b).filter((x) => x && typeof x === 'object');
}
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
// 着順（1〜6）の付いた艇がいる = 結果のあるレース
export function hasFinisher(row) {
  return boatsOf(row).some((b) => num(b.racer_place_number) >= 1 && num(b.racer_place_number) <= 6);
}
// 公式の結果ページに「レース中止」と出ていたレース（自前の取得だけが付ける印。上流は、中止も未確定も同じ空の行）。
//   着順の付いた艇がいる行は、印があっても中止にしない
export function isCancelled(row) {
  return !!row && row.race_cancelled === true && !hasFinisher(row);
}
// 着順の欄（コードも含む）が入っている艇の数。上流は着順の付かなかった艇にもコードを入れるので、多い方の行を採る
function placeCount(row) {
  return boatsOf(row).filter((b) => !Number.isNaN(num(b.racer_place_number))).length;
}
// 展示タイムのある艇の数
function exCount(row) {
  return boatsOf(row).filter((b) => num(b.racer_exhibition_time) > 0).length;
}

/**
 * 取得元を合わせる。sources = [{ programs, previews, results }]（行の配列。先のものを優先）。
 *   番組表: レースごとに、最初にある行。結果: 着順の付いた行のうち、着順の欄が多いもの。展示: 展示タイムの多いもの。
 *   どれかの取得元に「中止」の印があり、どこにも着順が無いレースは、採った行に印を移す。
 */
export function mergeDay(sources) {
  const pick = (kind, score) => {
    const best = new Map();
    for (const s of sources) {
      for (const r of (s && s[kind]) || []) {
        if (!r || r.race_stadium_number == null || r.race_number == null) continue;
        const k = raceKey(r);
        const sc = score(r);
        const cur = best.get(k);
        if (!cur || sc > cur[0]) best.set(k, [sc, r]);
      }
    }
    return Array.from(best.values()).map((x) => x[1]);
  };
  const cancelled = new Set();
  for (const s of sources) for (const r of (s && s.results) || []) if (isCancelled(r)) cancelled.add(raceKey(r));
  const mark = (r) =>
    cancelled.has(raceKey(r)) && !hasFinisher(r) && !r.race_cancelled ? { ...r, race_cancelled: true } : r;
  return {
    programs: pick('programs', () => 1),
    results: pick('results', (r) => (hasFinisher(r) ? 100 + placeCount(r) : placeCount(r))).map(mark),
    previews: pick('previews', exCount),
  };
}

/** 中止のレースを番組表から除いた日（そろい具合を、行われたレースだけで見るため）。{ day, cancelled: 除いた数 } */
export function withoutCancelled(day) {
  const off = new Set(((day && day.results) || []).filter(isCancelled).map(raceKey));
  const programs = ((day && day.programs) || []).filter((p) => p && !off.has(raceKey(p)));
  const all = new Set(((day && day.programs) || []).filter(Boolean).map(raceKey));
  return { day: { ...day, programs }, cancelled: [...all].filter((k) => off.has(k)).length };
}

/** その日のそろい具合: { np: 番組表のレース, res: 結果のあるレース, ex: 展示（4 艇以上）のあるレース } */
export function coverage(day) {
  const keys = new Set(((day && day.programs) || []).filter(Boolean).map(raceKey));
  // 同じレースの行が 2 つあっても 1 つに数える（リポジトリの日別ファイルと today.json は、同じ行を持つ）
  const count = (rows, ok) => {
    const seen = new Set();
    for (const r of rows || []) if (r && keys.has(raceKey(r)) && ok(r)) seen.add(raceKey(r));
    return seen.size;
  };
  return {
    np: keys.size,
    res: count(day && day.results, hasFinisher),
    ex: count(day && day.previews, (r) => exCount(r) >= 4),
  };
}

/**
 * 足し直す価値があるか: 結果のあるレースが増えた、または展示のあるレースがまとまって増えた。
 *   どちらかが減る足し直しはしない（当日の夜は Worker の展示で足し、翌日は Worker が次の日に切り替わっている。上流の展示が
 *   埋まる前に足し直すと、展示の値を失う）。
 */
export function isBetter(cov, old) {
  if (!old) return true;
  const res0 = old.res || 0,
    ex0 = old.ex || 0,
    margin = EX_MARGIN * cov.np;
  if (cov.res < res0 || cov.ex < ex0 - margin) return false;
  return cov.res > res0 || cov.ex > ex0 + margin;
}

// ---------- 取得元 ----------

// 1 件の時間切れは 12 秒（取れなければ、その取得元は無いものとして、ほかの取得元で進める）
async function fetchJsonUrl(url, timeoutMs = 12000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { accept: 'application/json' } });
    if (!r.ok) return null;
    return await r.json();
  } catch (_) {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/** 上流の日別ファイル（3 件。番組表が取れなければ null） */
export async function fetchDayUpstream(ymd, fetchJson = fetchJsonUrl) {
  const out = {};
  for (const k of KINDS) {
    const j = await fetchJson(UPSTREAM.replace('{kind}', k).replace('{yyyy}', ymd.slice(0, 4)).replace('{ymd}', ymd));
    out[k] = rowsOf(j, k).filter((r) => !dayOf(r) || dayOf(r) === ymd);
  }
  return out.programs.length ? out : null;
}

/** Worker の今の配信（3 件）。その日 (race_date) の行だけを採る。日付が違えば null（Worker は当日ぶんだけを持つ） */
export async function fetchDayWorker(ymd, fetchJson = fetchJsonUrl) {
  const out = {};
  for (const k of KINDS) {
    const j = await fetchJson(WORKER_API.replace('{kind}', k));
    out[k] = rowsOf(j, k).filter((r) => dayOf(r) === ymd);
  }
  return out.programs.length ? out : null;
}

/** リポジトリの番組表と結果（data/{programs,results}/<ymd>.json と today.json。その日の行だけ） */
export function readDayRepo(ymd, dataDir = DEFAULT_DATA) {
  const out = { programs: [], previews: [], results: [] };
  for (const k of ['programs', 'results']) {
    for (const name of [ymd + '.json', 'today.json']) {
      let j = null;
      try {
        j = JSON.parse(fs.readFileSync(path.join(dataDir, k, name), 'utf8'));
      } catch (_) {
        j = null;
      }
      const fileDay = dayOf(j);
      for (const r of rowsOf(j, k)) {
        const d = dayOf(r) || fileDay || (name === 'today.json' ? '' : ymd);
        if (d === ymd) out[k].push(r);
      }
    }
  }
  return out.programs.length ? out : null;
}

/**
 * その日のデータを、取得元から集めて合わせる。戻り値: { programs, previews, results, from: [使えた取得元] }（番組表が無ければ null）
 *   today = 今日（JST）。Worker を見るのは、その日が今日の時だけ。
 */
export async function gatherDay(
  ymd,
  { today, fetchJson = fetchJsonUrl, dataDir = DEFAULT_DATA, worker = true, upstream = true } = {}
) {
  const sources = [],
    from = [];
  const add = (name, day) => {
    if (!day) return;
    sources.push(day);
    from.push(name);
  };
  if (upstream) add('上流', await fetchDayUpstream(ymd, fetchJson));
  if (worker && ymd === today) add('Worker', await fetchDayWorker(ymd, fetchJson));
  add('リポジトリ', readDayRepo(ymd, dataDir));
  if (!sources.length) return null;
  const day = mergeDay(sources);
  day.from = from;
  return day.programs.length ? day : null;
}

// ---------- 作る・進める ----------

/** 最初から作る: 置いてあるファイルを from〜to の順に足す（毎晩と同じ formApplyDayOpen で足す） */
export function bootstrap({ up, from = FIRST_DAY, to, log = () => {} }) {
  const state = FU.formNew();
  let days = 0,
    races = 0;
  for (let ymd = from; ymd <= to; ymd = ymdAdd(ymd, 1)) {
    const day = {};
    for (const k of KINDS) {
      try {
        day[k] = rowsOf(JSON.parse(fs.readFileSync(path.join(up, k, ymd + '.json'), 'utf8')), k);
      } catch (_) {
        day[k] = [];
      }
    }
    if (!day.programs.length || !day.results.length) continue;
    const n = FU.formApplyDayOpen(state, ymd, day.programs, day.previews, day.results);
    if (n >= 0) {
      days++;
      races += n;
      state.cov = coverage(day);
    }
    if (days % 365 === 0) log(`  ${ymd} ${days} 日 ${races} レース`);
  }
  return { state, days, races };
}

/**
 * 進める。getDay(ymd) → { programs, previews, results }（合わせた後の行。無ければ null）。now = 今の時刻（ミリ秒）。
 *   戻り値: { applied: [足した日], reapplied: 足し直した日 | null, stopped: 止まった理由 | null }
 */
export async function update({ state, now, getDay, maxDays = 40, log = () => {} }) {
  const out = { applied: [], reapplied: null, stopped: null };
  if (!state || !state.asof) {
    out.stopped = '集計のファイルが無い（--bootstrap で作る）';
    return out;
  }
  const today = todayJst(now),
    hour = hourJst(now);
  // 1) 最後に足した日: 結果があとから増えていれば、足す前に戻して足し直す。
  //    もう全部そろっている日（結果も展示も、番組表のレース数ぶんある）は、取りに行かない
  const cov0 = state.cov;
  const complete = !!cov0 && cov0.np > 0 && cov0.res >= cov0.np && cov0.ex >= cov0.np;
  if (state.p && state.asof <= today && !complete) {
    const ymd = state.asof;
    const day = await getDay(ymd);
    const cov = day ? coverage(day) : null;
    if (cov && cov.np > 0 && isBetter(cov, state.cov)) {
      const before = state.cov;
      FU.formRevertDay(state);
      const n = FU.formApplyDayOpen(state, ymd, day.programs, day.previews, day.results);
      state.cov = cov;
      out.reapplied = ymd;
      log(
        `  ${ymd}: 足し直し ${n} レース（結果 ${before ? before.res : '-'} → ${cov.res} / ${cov.np}・展示 ${cov.ex}）`
      );
    }
  }
  // 2) 次の日から今日まで
  for (let ymd = ymdAdd(state.asof, 1); ymd <= today; ymd = ymdAdd(ymd, 1)) {
    if (out.applied.length >= maxDays) {
      out.stopped = `1 回の上限 ${maxDays} 日`;
      break;
    }
    if (ymd === today && hour < EVENING_HOUR) break; // 当日ぶんは夜から
    const age = daysBetween(ymd, today); // 0 = 今日
    const late = age >= 2 || (age === 1 && hour >= LATE_HOUR);
    const day = await getDay(ymd);
    const cov = day ? coverage(day) : { np: 0, res: 0, ex: 0 };
    if (cov.np === 0) {
      // 番組表が、どこからも取れない: 取得元が止まっているだけかもしれないので待つ。何日も続いたら、その日を飛ばす
      if (age < GIVE_UP_DAYS) {
        out.stopped = `${ymd} の番組表がまだ取れない`;
        break;
      }
      FU.formApplyDayOpen(state, ymd, [], [], []);
      state.cov = cov;
      out.applied.push(ymd);
      log(`  ${ymd}: ${GIVE_UP_DAYS} 日待っても番組表が取れないので飛ばした`);
      continue;
    }
    if (cov.res < MIN_RES_FRACTION * cov.np) {
      // 結果がまだ少ない: 待つ。1 つも無い日は翌々日まで、少しでもある日は翌日の 6 時まで（その後は、ある分で足す）
      const giveUp = cov.res === 0 ? age >= 2 : late;
      if (!giveUp) {
        out.stopped = `${ymd} はまだ結果が少ない（${cov.res} / ${cov.np}）`;
        break;
      }
    }
    const n = FU.formApplyDayOpen(state, ymd, day.programs, day.previews, day.results);
    state.cov = cov;
    out.applied.push(ymd);
    log(
      `  ${ymd}: ${n} レース（結果 ${cov.res} / ${cov.np}・展示 ${cov.ex}${day.from ? '・' + day.from.join(' + ') : ''}）`
    );
  }
  return out;
}

export function writeState(file, state) {
  const out = FU.formSerialize(state);
  out.updated_at = new Date().toISOString();
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(out));
  fs.renameSync(tmp, file);
  return fs.statSync(file).size;
}

function parseArgs(argv) {
  const a = {
    mode: null,
    up: null,
    from: FIRST_DAY,
    to: null,
    out: null,
    file: DEFAULT_FILE,
    data: DEFAULT_DATA,
    now: null,
    maxDays: 40,
    worker: true,
    upstream: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--bootstrap') a.mode = 'bootstrap';
    else if (k === '--update') a.mode = 'update';
    else if (k === '--up') a.up = argv[++i];
    else if (k === '--from') a.from = argv[++i];
    else if (k === '--to') a.to = argv[++i];
    else if (k === '--out') a.out = argv[++i];
    else if (k === '--file') a.file = argv[++i];
    else if (k === '--data') a.data = argv[++i];
    else if (k === '--now') a.now = Date.parse(argv[++i]);
    else if (k === '--max-days') a.maxDays = +argv[++i];
    else if (k === '--no-worker') a.worker = false;
    else if (k === '--no-upstream') a.upstream = false;
    else throw new Error('知らない引数: ' + k);
  }
  if (a.now != null && !Number.isFinite(a.now)) throw new Error('--now は ISO の時刻（例 2026-12-01T13:30:00Z）');
  return a;
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  if (a.mode === 'bootstrap') {
    if (!a.up || !a.to || !a.out) throw new Error('--bootstrap には --up <dir> --to <YYYYMMDD> --out <file>');
    const t0 = Date.now();
    const r = bootstrap({ up: a.up, from: a.from, to: a.to, log: console.log });
    const size = writeState(a.out, r.state);
    console.log(
      `${r.days} 日 / ${r.races} レース / 選手 ${Object.keys(r.state.r).length} 人 → ${a.out}（${size} バイト・${Math.round((Date.now() - t0) / 1000)} 秒）asof ${r.state.asof}`
    );
    return 0;
  }
  if (a.mode === 'update') {
    let state = null;
    try {
      state = JSON.parse(fs.readFileSync(a.file, 'utf8'));
    } catch (_) {
      state = null;
    }
    const now = a.now == null ? Date.now() : a.now;
    const today = todayJst(now);
    const getDay = (ymd) => gatherDay(ymd, { today, dataDir: a.data, worker: a.worker, upstream: a.upstream });
    const r = await update({ state, now, getDay, maxDays: a.maxDays, log: console.log });
    if (r.applied.length || r.reapplied) {
      const size = writeState(a.file, state);
      console.log(
        `集計を進めた: 足した日 ${r.applied.length}・足し直し ${r.reapplied || 'なし'}（〜${state.asof}）→ ${a.file}（${size} バイト）`
      );
    } else console.log(`進めた日は無い（asof ${state ? state.asof : '-'}）`);
    if (r.stopped) console.log('止まった所: ' + r.stopped);
    return 0;
  }
  throw new Error('--bootstrap か --update を付ける');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (c) => process.exit(c),
    (e) => {
      console.error(String((e && e.message) || e));
      process.exit(1);
    }
  );
}
