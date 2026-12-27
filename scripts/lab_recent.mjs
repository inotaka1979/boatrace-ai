#!/usr/bin/env node
/**
 * 裏ページ（lab.html）の「最近」の表のデータ data/lab/recent.json を、1 日ずつ足す（2026-12-24）。
 *
 *   node scripts/lab_recent.mjs [--file data/lab/recent.json] [--now <ISO の時刻>] [--max-days 40]
 *                               [--up <dir>]（上流の日別ファイルを置いた所から読む。通信しない）[--no-odds] [--hist <git の clone>]
 *
 * なぜ: 過去の表（data/lab/bet_compare.json）は、公開の確定オッズが 2026-10-18 で止まり、それより先へ伸ばせない。
 *   利用者の決定（2026-12-24「作る」）: 過去の表は残し、2026-12-01 からの「最近」の表を別に足す。
 *
 * 表は 2 つ。どちらも混ぜない:
 *   all = オッズを使わない買い方だけ。結果のそろった 6 艇のレース全部
 *   pre = 全部の買い方。Worker が締切 2〜6 分前（2026-12-27 まで 1〜5 分前）に控えたオッズ（cloudflare-worker/lab_odds.js）を、
 *         5 券種とも読めたレースだけ。票がまだ無くてオッズの付かない艇・組は「買わない」として、そのレースも数える（oddsOf）
 *   （確定オッズで期待値の買い方を選ぶと、実際より良く出る。過去の表と同じ表に混ぜない）
 *
 * 決まり:
 *   - 足した日は計算し直さない（pre の数え方を変えた時だけ、控えの残っている日を 1 回数え直す。recountPre）。予想は、足した時のアプリの重み（src/analysis/l2_weights.js）で作る。その重みの当てはめに
 *     使った期間（ファイルの先頭の「当てはめ: 開始〜終わり」）に入る日は数えない（答えを見た後の成績になる）。
 *   - 集計 (form) は、その日の前の日までのもの。data/db/form.json が 1 日先まで進んでいれば、足す前に戻す（formRevertDay）。
 *     合う日付が無ければ git の履歴から探す（何日か動かなくても、あとから追いつける）。
 *   - 予想は fit_l2_weights.mjs の runFeatures（アプリの実物）、組は src/reporting/lab_picks.js の labPicks（アプリと同じ）。
 *   - 公式に「レース中止」と出たレースは、そろったかの判定（結果 95%・展示 90%）から外す（2026-12-27。days の nc = 中止の数）。
 *     印の無い、着順の無いレースは「まだ取れていない」と見て待つ。
 *   - 結果がそろわない日は待つ（pending に理由を書く。画面に出る）。オッズの控えが読めなかった日は、控えが残っている間
 *     （14 日）やり直す。読めないまま過ぎたら、その日は pre に入らない（days の os に残る）。
 *   - オッズを数えられなかったレースは、理由ごとの数を days の mi に残す（2026-12-25。missReason）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { gatherDay, coverage, withoutCancelled, ymdAdd, todayJst, KINDS } from './build_form.mjs';
import { runFeatures, TRIFECTA_ORDER } from './fit_l2_weights.mjs';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const FU = require('./form_update.js');

export const VERSION = 1;
export const FIRST_DAY = '20261201'; // いまの重みは 2026-11-29 まで、集計の控えは 11-30 から
export const DEFAULT_FILE = path.join(ROOT, 'data', 'lab', 'recent.json');
export const ODDS_URL = 'https://boatrace-scrape-trigger.inotaka1979.workers.dev/api/lab-odds';
export const ODDS_KEEP_DAYS = 14; // cloudflare-worker/lab_odds.js の LAB_ODDS_TTL_SEC
export const WAIT_DAYS = 4; // 結果・展示がそろわない日は、この日数まで待つ。過ぎたら、ある分で足す
export const WARM_DAYS = 90; // 直近の着順（20 走）と場の 1 着率（45 日）を温める日数。data/results から読む
export const TYPES = ['honmei', 'middle', 'ana'];
const GROUP = { win: '単勝', ex: '2連単', qu: '2連複', tri: '3連単', trio: '3連複' };
const ALLOC_BUDGET = 1000;

export function daysBetween(a, b) {
  const t = (s) => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8));
  return Math.round((t(b) - t(a)) / 86400000);
}

/** 重みの当てはめに使った期間の終わり（l2_weights.js の先頭。emit が書く）。読めなければ例外（数えてよい日を決められない） */
export function trainedTo(src) {
  const m = /当てはめ: (\d{8})〜(\d{8})/.exec(String(src || ''));
  if (!m) throw new Error('l2_weights.js の先頭から、当てはめの期間を読めない');
  return m[2];
}

/** 組の選び方（アプリの部品 src/reporting/lab_picks.js の実物）を読み込む */
export function loadLabPicks() {
  const ctx = vm.createContext({});
  const src = fs.readFileSync(path.join(ROOT, 'src', 'reporting', 'lab_picks.js'), 'utf8');
  vm.runInContext(src, ctx, { filename: 'lab_picks.js' });
  return ctx;
}

/** 買い方の一覧（lab_picks.js の LAB_STRATEGIES + 割り振り。並びは bet_compare.json と同じ） */
export function strategiesOf(ctx) {
  const base = Array.from(ctx.LAB_STRATEGIES).map((s) => ({ id: s[0], kind: s[1], label: s[2], group: GROUP[s[1]], odds: !!s[3] }));
  const alloc = Array.from(ctx.LAB_ALLOC_IDS).map((id) => {
    const b = base.find((s) => s.id === id);
    return { id: id + '_a', kind: b.kind, label: b.label + ' 1000円を確率に比例', group: b.group, odds: false, budget: ALLOC_BUDGET };
  });
  return base.concat(alloc);
}

/** 結果の払戻 → 券種ごとに {組: 100 円あたりの払戻}。2 連複・3 連複は小さい順の '1-2'。同着は全部 */
export function winnersOf(res) {
  const pay = (res && res.payouts) || {};
  const out = { win: {}, ex: {}, qu: {}, tri: {}, trio: {} };
  for (const [key, kind, n, sort] of [
    ['win', 'win', 1, false], ['exacta', 'ex', 2, false], ['quinella', 'qu', 2, true],
    ['trifecta', 'tri', 3, false], ['trio', 'trio', 3, true],
  ]) {
    for (const e of Array.isArray(pay[key]) ? pay[key] : []) {
      const c = String((e && e.combination) || '').match(/[1-6]/g) || [];
      const yen = Math.trunc(+(e && (e.payout || e.amount)) || 0);
      if (c.length !== n || new Set(c).size !== n || !(yen > 0)) continue;
      if (sort) c.sort();
      const k = c.join('-');
      out[kind][k] = (out[kind][k] || 0) + yen;
    }
  }
  return out;
}
const hasAllPayouts = (w) => Object.values(w).every((x) => Object.keys(x).length > 0);

/**
 * 1 券種のオッズが、票の入った分を全部含んでいるか（2026-12-27）。
 *   オッズ = 0.75 × 全部の票 ÷ その組の票（0.1 未満は切り捨て）なので、票のある組を全部読めていれば、1/オッズ の合計は
 *   必ず 1/0.75 = 1.333 以上。読み損ねた組があれば、その組の票の割合だけ小さくなる。票の無い組はオッズが付かず、
 *   無くても合計は変わらない。data/odds の 12/8〜26 の単勝 1,834 レース（票の無い艇のある 405 を含む）で、下回ったものは 0。
 *   いちばん低いオッズが 1.0 の時は、本当の値が 1 を切っていても 1.0 と出るので、合計では確かめられない（読めたものとする）。
 */
export const MIN_INV_SUM = 1.3;
export function oddsComplete(o) {
  const v = o && typeof o === 'object' ? Object.values(o).map(Number).filter((x) => x > 0 && Number.isFinite(x)) : [];
  return Math.min(...v) <= 1 || v.reduce((a, x) => a + 1 / x, 0) >= MIN_INV_SUM;
}

/**
 * 控えの 1 レース分 → labPicks のオッズ。読めなかった券種が 1 つでもあれば null。
 *   票の無い艇・組は、オッズが無いまま渡す（オッズを使う買い方は、その組を買わない。その艇が勝てば、ふつうに外れ）。
 *   過去の表 (bet_compare.py の odds_ok) は確定オッズなので、単勝は 6 艇そろったレースだけのまま。
 */
export function oddsOf(r) {
  if (!r || ![r.w, r.x, r.q, r.t, r.r].every(oddsComplete)) return null;
  return { win: r.w, exacta: r.x, quinella: r.q, trifecta: r.t, trio: r.r };
}

/** 控えの文書たち → {'場-R': 1 レース分}。取り終えたのが締切より後の文書は使わない。締切が動いて 2 回あれば、後の回 */
export function racesOfDocs(docs) {
  const out = {};
  for (const tick of Object.keys(docs || {}).sort((a, b) => a - b)) {
    const doc = docs[tick];
    for (const [k, r] of Object.entries((doc && doc.r) || {})) {
      if (!r || !(r.c > +tick) || (doc.at && doc.at > r.c * 60000)) continue;
      out[k] = r;
    }
  }
  return out;
}

/** 締切の分 → そのレースを取った回の分（lab_odds.js の labTickFor と同じ） */
export const tickFor = (closeMin) => closeMin - 2 - ((((closeMin - 4) % 5) + 5) % 5);

/**
 * 締切前オッズを数えられなかったレースの理由（2026-12-25。控えの文書の m = lab_odds.js が残す）。k = '場-R'、closeMin = 締切の分
 *   to / late / h403 / net / stop / none … = その理由で取れなかった券種がある（2 つ以上なら + でつなぐ）
 *   nodoc = その回の文書が無い（途中で止まったか、書けなかった）/ norow = 文書はあるが、そのレースが無い
 *   after = 取り終えたのが締切の後 / few = 取れたが、オッズの一部を読めていない（oddsComplete）/ old = 理由を残す前の文書
 */
export function missReason(docs, k, closeMin) {
  const all = docs || {};
  const ticks = Object.keys(all).sort((a, b) => a - b);
  const has = (part) => ticks.filter((t) => all[t] && all[t][part] && all[t][part][k]);
  const doc = all[has('m').pop()];
  if (doc) return [...new Set(Object.values(doc.m[k]).map(String))].sort().join('+');
  const got = has('r').pop();
  if (got) {
    if (!racesOfDocs(all)[k]) return 'after';
    return all[got].s ? 'few' : 'old';
  }
  const own = Number.isFinite(closeMin) ? all[tickFor(closeMin)] : null;
  if (!own) return 'nodoc';
  return own.s ? 'norow' : 'old';
}

/** 番組表の締切（JST の 'YYYY-MM-DD HH:MM:SS'）→ epoch 分。読めなければ NaN */
export function closeMinOf(p) {
  const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)/.exec(String((p && p.race_closed_at) || ''));
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 60000 - 540 : NaN;
}

/** その日の控えの回（JST 8:00〜22:00 の、分 % 5 = 2）。lab_odds.js の LAB_ODDS_EVERY_MIN / LAB_ODDS_PHASE */
export function ticksOfDay(ymd) {
  const base = Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)) / 60000 - 540;
  const out = [];
  for (let m = base + 480; m <= base + 1320; m++) if (m % 5 === 2) out.push(m);
  return out;
}

/** Worker の控えを読む。{ os: 'ok' | 'none'（控えが無い）| 'error'（読めなかった）, races }。1 回でも読めなければ error（一部だけで数えない） */
export async function fetchOdds(ymd, fetchFn = fetch) {
  const ticks = ticksOfDay(ymd);
  const docs = {};
  for (let i = 0; i < ticks.length; i += 40) {
    let j = null;
    for (let k = 0; k < 2 && !j; k++) {
      try {
        const res = await fetchFn(ODDS_URL + '?hd=' + ymd + '&t=' + ticks.slice(i, i + 40).join(','), { signal: AbortSignal.timeout(20000) });
        if (res.ok) j = await res.json();
      } catch (_) {
        j = null;
      }
    }
    if (!j || !j.docs || typeof j.docs !== 'object') return { os: 'error', races: {} };
    Object.assign(docs, j.docs);
  }
  const races = racesOfDocs(docs);
  return { os: Object.keys(races).length ? 'ok' : 'none', races, docs };
}

// ---------- 表に足す ----------

// pre の数え方の版。変えたら上げる（控えの残っている日を、1 回だけ数え直す）
//   2 = 票の無い艇・組のあるレースも数える（2026-12-27。1 = 単勝 6 艇・3連単 100 組…がそろったレースだけ）
export const PRE_RULE = 2;

const emptyTable = (strategies) => ({ strategies, races: 0, months: [], rows: [] });

export function newState(strategies) {
  return {
    version: VERSION, updated_at: null, from: FIRST_DAY, stake: 100, types: TYPES,
    stadiums: Array.from({ length: 24 }, (_, i) => i + 1),
    all: emptyTable(strategies.filter((s) => !s.odds)), pre: emptyTable(strategies),
    days: [], pending: [], pre_rule: PRE_RULE,
  };
}

const isEv = (id) => /^[A-Z]_ev/.test(id); // 1 レースの点数が変わる買い方。[.., 点数², 払戻×点数] も残す

/** 1 レースを表に足す。bets = {買い方: [[組, 100 円の口数], …]}、win = winnersOf の値 */
export function addRace(table, race, bets, win) {
  const mon = race.d.slice(0, 6);
  if (table.months.indexOf(mon) < 0) {
    // 月は古い順。間に入る時は、行の月の番号を付け直す
    const old = table.months.slice();
    table.months.push(mon);
    table.months.sort();
    for (const row of table.rows) row[1] = table.months.indexOf(old[row[1]]);
  }
  const key = [race.s - 1, table.months.indexOf(mon), Math.max(0, TYPES.indexOf(race.t))];
  if (TYPES.indexOf(race.t) < 0) key[2] = 1; // 判定が無い時は混戦（bet_compare.py と同じ）
  let row = table.rows.find((r) => r[0] === key[0] && r[1] === key[1] && r[2] === key[2]);
  if (!row) {
    row = [...key, table.strategies.map((s) => (isEv(s.id) ? [0, 0, 0, 0, 0, 0, 0] : [0, 0, 0, 0, 0]))];
    table.rows.push(row);
  }
  table.strategies.forEach((s, j) => {
    const list = bets[s.id] || [];
    const pts = list.reduce((a, x) => a + x[1], 0);
    if (!pts) return;
    const pay = list.reduce((a, x) => a + (win[s.kind][x[0]] || 0) * x[1], 0);
    const c = row[3][j];
    c[0] += 1;
    c[1] += pts;
    c[2] += pay > 0 ? 1 : 0;
    c[3] += pay;
    c[4] = Math.round((c[4] + (pay * pay) / 1e4) * 100) / 100;
    if (c.length > 5) {
      c[5] += pts * pts;
      c[6] += pay * pts;
    }
  });
  table.races += 1;
}

/** 1 レースの、買い方ごとの組と口数（アプリの labPicks・labAllocate）。オッズが無ければ、オッズを使う買い方は空 */
export function betsOf(ctx, strategies, triDist, odds) {
  const picks = ctx.labPicks(triDist, odds || {});
  const out = {};
  for (const s of strategies) {
    const p = picks[s.id.replace(/_a$/, '')];
    const tk = p ? Array.from(p.tickets) : [];
    const units = s.budget ? Array.from(ctx.labAllocate(tk.map((x) => x.prob), s.budget / 100)) : tk.map(() => 1);
    out[s.id] = tk.map((x, i) => [x.combo.replace(/=/g, '-'), units[i]]).filter((x) => x[1] > 0);
  }
  return out;
}

// ---------- その日の前の日までの集計 ----------

/** 候補の集計 → その日の予想に使える形（前の日まで足したもの）。使えなければ null */
export function formFor(ymd, st) {
  if (!st || !st.r || st.v !== FU.formNew().v) return null;
  const prev = ymdAdd(ymd, -1);
  if (st.asof === prev) return st;
  if (st.asof === ymd && st.p && st.p.asof === prev) return FU.formRevertDay(st) ? st : null;
  return null;
}

/** git の履歴から data/db/form.json を探す人を作る。clone は最初に要った時に 1 回だけ */
export function historyForms({ dir, repo, since, log = () => {} }) {
  let hist = dir || null, list = null;
  const git = (...a) => execFileSync('git', ['-C', hist, ...a], { encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'] });
  return (ymd) => {
    if (!list) {
      if (!hist) {
        hist = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-hist-'));
        log('  集計の過去の版を読む（git の履歴 ' + since + ' から）');
        execFileSync('git', ['clone', '-q', '--filter=blob:none', '--no-checkout', '--shallow-since=' + since, repo, hist], { stdio: 'ignore' });
      }
      list = git('log', '--format=%H %ct', '--', 'data/db/form.json').trim().split('\n').filter(Boolean).map((l) => l.split(' '));
    }
    // その日の分を足すのは、その日の 21 時（JST）から翌日の夜まで。新しい版から見る（足し直した後の値がある）
    const day0 = Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)) / 1000 - 9 * 3600;
    for (const [sha, ct] of list) {
      if (+ct < day0 || +ct > day0 + 3 * 86400) continue;
      try {
        const st = formFor(ymd, JSON.parse(git('show', sha + ':data/db/form.json')));
        if (st) return st;
      } catch (_) {
        /* 読めない版は飛ばす */
      }
    }
    return null;
  };
}

// ---------- 1 日分 ----------

/** その日の予想と結果。[{d, s, r, t, dist: {'1-2-3': 確率}, win}]（6 艇が出て、5 券種の払戻がそろったレース） */
export function predictDay({ ymd, day, form, warm }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-day-'));
  try {
    for (const k of KINDS) {
      fs.mkdirSync(path.join(tmp, k));
      fs.writeFileSync(path.join(tmp, k, ymd + '.json'), JSON.stringify({ [k]: day[k] }));
    }
    const f = path.join(tmp, 'dist.f32');
    const { rows } = runFeatures({ up: tmp, form, warm, handbooks: [], from: ymd, to: ymd, dist: f });
    const b = fs.readFileSync(f);
    const P = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    const res = new Map(day.results.map((x) => [x.race_stadium_number + '-' + x.race_number, x]));
    const out = [];
    rows.forEach((r, i) => {
      const p = P.subarray(i * 120, i * 120 + 120);
      if (r.b.length !== 6 || !(p.reduce((a, v) => a + v, 0) > 0.99)) return;
      const win = winnersOf(res.get(r.s + '-' + r.r));
      if (!hasAllPayouts(win)) return;
      out.push({ d: ymd, s: r.s, r: r.r, t: r.t, win, dist: Object.fromEntries(TRIFECTA_ORDER.map((k, q) => [k, p[q]])) });
    });
    return out;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** ymd より前の WARM_DAYS 日の結果（リポジトリの data/results。無い日は飛ばす） */
export function warmResults(ymd, dataDir) {
  const out = [];
  for (let i = WARM_DAYS; i >= 1; i--) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dataDir, 'results', ymdAdd(ymd, -i) + '.json'), 'utf8'));
      if (Array.isArray(j.results) && j.results.length) out.push(j.results);
    } catch (_) {
      /* 無い日 */
    }
  }
  return out;
}

/**
 * 進める。state は書き換える。
 *   deps = { ctx（labPicks を持つ）, getDay(ymd), getOdds(ymd), getForm(ymd), warmOf(ymd), trained, now, maxDays, log, predict }
 * 戻り値: { added: [日], odds: [オッズの分を足した日] }
 */
export async function update(state, deps) {
  const { ctx, getDay, getOdds, getForm, warmOf, trained, now, maxDays = 40, log = () => {}, predict = predictDay } = deps;
  const today = todayJst(now);
  const strategies = strategiesOf(ctx);
  const same = (t, list) => JSON.stringify(t.strategies.map((s) => s.id)) === JSON.stringify(list.map((s) => s.id));
  if (state.version !== VERSION || !same(state.pre, strategies) || !same(state.all, strategies.filter((s) => !s.odds))) {
    throw new Error('recent.json の版か、買い方の一覧が違う（作り直す: ファイルを消して流す）');
  }
  const done = { added: [], odds: [], recount: null };
  const pending = [];
  const byDay = new Map(state.days.map((x) => [x.d, x]));
  const addPre = (rec, races, got, day) => {
    rec.os = got.os;
    rec.o = 0;
    const close = new Map(day.programs.map((p) => [p.race_stadium_number + '-' + p.race_number, closeMinOf(p)]));
    const why = {};
    for (const r of races) {
      const k = r.s + '-' + r.r;
      const od = oddsOf(got.races[k]);
      if (!od) {
        const w = got.docs ? missReason(got.docs, k, close.get(k)) : '';
        if (w) why[w] = (why[w] || 0) + 1;
        continue;
      }
      addRace(state.pre, r, betsOf(ctx, state.pre.strategies, r.dist, od), r.win);
      rec.o++;
    }
    if (rec.os === 'ok' && !rec.o) rec.os = 'none';
    delete rec.mi;
    if (rec.os === 'ok' && Object.keys(why).length) rec.mi = why;
  };
  const oddsLeft = (ymd) => daysBetween(ymd, today) < ODDS_KEEP_DAYS;
  // pre の数え方が変わった時: 控えの残っている日を、全部そろって読めた時だけ、まとめて数え直す。
  //   1 日でも読めなければ何も変えない（前の数え方と混ぜない）。次の回にまたやる。
  const recountPre = async () => {
    const jobs = [];
    for (const rec of state.days) {
      if (rec.skip || rec.os !== 'ok') continue;
      if (!oddsLeft(rec.d) || rec.d <= trained) {
        jobs.push({ rec, lost: true });
        continue;
      }
      const got = await getOdds(rec.d);
      const day = got.os === 'error' ? null : await getDay(rec.d);
      const form = day ? getForm(rec.d) : null;
      if (!form) return rec.d + (got.os === 'error' ? ' の控えを読めない' : ' の予想を作り直せない');
      jobs.push({ rec, got, day, races: predict({ ymd: rec.d, day, form, warm: warmOf(rec.d) }) });
    }
    const before = state.pre;
    state.pre = emptyTable(strategies);
    const rows = [];
    const drift = [];
    for (const j of jobs) {
      const o = j.rec.o;
      if (j.lost) {
        Object.assign(j.rec, { os: 'old', o: 0 });
        delete j.rec.mi;
      } else {
        addPre(j.rec, j.races, j.got, j.day);
        drift.push(...driftOf(j.races, j.got));
      }
      rows.push({ d: j.rec.d, n: j.rec.n, before: o, after: j.rec.o });
    }
    done.recount = { rows, before, after: state.pre, drift };
    return null;
  };
  if ((state.pre_rule || 1) !== PRE_RULE) {
    const why = await recountPre();
    if (why) {
      log('::warning::締切前オッズの数え直しができないので、今回は何も足さない（' + why + '）');
      return done;
    }
    state.pre_rule = PRE_RULE;
    recountText(done.recount).forEach(log);
  }
  let used = 0;
  for (let ymd = state.from; ymd < today; ymd = ymdAdd(ymd, 1)) {
    const old = byDay.get(ymd);
    const retryOdds = !!old && !old.skip && old.os !== 'ok' && old.os !== 'old' && oddsLeft(ymd);
    if (old && !retryOdds) continue;
    if (used >= maxDays) break;
    used++;
    const age = daysBetween(ymd, today);
    const wait = (why) => {
      pending.push({ d: ymd, why });
      log('  ' + ymd + ': まだ足せない（' + why + '）');
    };
    const skip = (why, text) => {
      const rec = { d: ymd, n: 0, o: 0, skip: why };
      state.days.push(rec);
      byDay.set(ymd, rec);
      log('  ' + ymd + ': 数えない（' + text + '）');
    };
    if (ymd <= trained) {
      if (!old) skip('fit', '重みの当てはめに使った日');
      continue;
    }
    let got = null;
    if (old) {
      got = await getOdds(ymd);
      if (got.os !== 'ok') {
        old.os = got.os; // 控えが無い・読めない: 残っている間は、次の回にまた見る
        continue;
      }
    }
    const day = await getDay(ymd);
    const held = withoutCancelled(day);
    const cov = coverage(held.day); // np = 中止を除いたレースの数
    if (!old) {
      const full = cov.np > 0 ? cov.res >= 0.95 * cov.np && cov.ex >= 0.9 * cov.np : held.cancelled > 0; // 全部中止の日は待たない
      if (!full && age <= WAIT_DAYS) {
        wait(cov.np ? 'results' : 'programs');
        continue;
      }
      if (!cov.res) {
        skip('nodata', '結果が無い');
        continue;
      }
    } else if (!day) continue;
    const form = getForm(ymd);
    if (!form) {
      if (old) continue;
      if (age <= WAIT_DAYS) wait('form');
      else skip('form', '前の日までの集計が見つからない');
      continue;
    }
    const races = predict({ ymd, day, form, warm: warmOf(ymd) });
    if (old) {
      addPre(old, races, got, day);
      done.odds.push(ymd);
      log('  ' + ymd + ': 締切前オッズの分を足した ' + old.o + ' レース');
      continue;
    }
    if (!races.length) {
      skip('nodata', '数えられるレースが無い');
      continue;
    }
    const rec = { d: ymd, np: cov.np, n: 0, o: 0, os: 'old', w: trained };
    if (held.cancelled) rec.nc = held.cancelled;
    for (const r of races) {
      addRace(state.all, r, betsOf(ctx, state.all.strategies, r.dist, null), r.win);
      rec.n++;
    }
    if (oddsLeft(ymd)) addPre(rec, races, await getOdds(ymd), day);
    state.days.push(rec);
    byDay.set(ymd, rec);
    done.added.push(ymd);
    log('  ' + ymd + ': ' + rec.n + ' / ' + rec.np + ' レース' + (rec.nc ? '（ほかに中止 ' + rec.nc + '）' : '') + '・締切前オッズ ' + rec.o + '（' + rec.os + '）'
      + (rec.mi ? '・取れなかった理由 ' + JSON.stringify(rec.mi) : ''));
  }
  state.days.sort((a, b) => (a.d < b.d ? -1 : 1));
  state.pending = pending;
  for (const t of [state.all, state.pre]) t.rows.sort((a, b) => a[1] - b[1] || a[0] - b[0] || a[2] - b[2]);
  return done;
}

// ---------- 数え直しの記録（ログだけ） ----------

/** 買い方ごとの [数えたレース, 回収率] */
export function roiOf(table) {
  const out = {};
  table.strategies.forEach((s, j) => {
    const t = table.rows.reduce((a, r) => [a[0] + r[3][j][0], a[1] + r[3][j][1], a[2] + r[3][j][3]], [0, 0, 0]);
    out[s.id] = [t[0], t[1] ? t[2] / (t[1] * 100) : 0];
  });
  return out;
}

/** 当たった組の、控えのオッズと確定した払戻の差。[{lead: 締切まで何分の時に取ったか, kind, x: ln(払戻/100 ÷ 控え)}] */
export function driftOf(races, got) {
  const out = [];
  for (const r of races) {
    const k = r.s + '-' + r.r;
    const tick = Object.keys(got.docs || {}).filter((t) => got.docs[t].r && got.docs[t].r[k]).map(Number).pop();
    const o = oddsOf(got.races[k]);
    if (!tick || !o) continue;
    for (const [kind, key] of [['ex', 'exacta'], ['tri', 'trifecta']]) {
      const hit = Object.entries(r.win[kind] || {});
      if (hit.length === 1 && o[key][hit[0][0]] > 0) out.push({ lead: got.races[k].c - tick, kind, x: Math.log(hit[0][1] / 100 / o[key][hit[0][0]]) });
    }
  }
  return out;
}

export function recountText({ rows, before, after, drift }) {
  const a = roiOf(before), b = roiOf(after);
  const med = (v) => v.sort((p, q) => p - q)[v.length >> 1];
  const out = ['締切前オッズの数え直し: ' + before.races + ' → ' + after.races + ' レース'];
  for (const r of rows) out.push('  ' + r.d + ': ' + r.before + ' → ' + r.after + '（' + r.n + ' レース中）');
  for (const s of after.strategies) {
    const [n0, r0] = a[s.id], [n1, r1] = b[s.id];
    out.push('  ' + s.id + (s.odds ? ' *' : '') + ': ' + n0 + ' レース ' + r0.toFixed(3) + ' → ' + n1 + ' レース ' + r1.toFixed(3));
  }
  for (const kind of ['ex', 'tri'])
    for (let lead = 1; lead <= 6; lead++) {
      const v = drift.filter((x) => x.kind === kind && x.lead === lead).map((x) => x.x);
      if (v.length) out.push('  控えと確定の差 ' + GROUP[kind] + ' 締切まで ' + lead + ' 分: ' + v.length + ' レース・真ん中 '
        + med(v.slice()).toFixed(3) + '・大きさの真ん中 ' + med(v.map(Math.abs)).toFixed(3) + '（ln）');
    }
  return out;
}

// ---------- CLI ----------

export function parseArgs(argv) {
  const a = { file: DEFAULT_FILE, data: path.join(ROOT, 'data'), now: Date.now(), maxDays: 40, up: null, odds: true, hist: null };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--file') a.file = argv[++i];
    else if (k === '--now') a.now = Date.parse(argv[++i]);
    else if (k === '--max-days') a.maxDays = +argv[++i];
    else if (k === '--up') a.up = argv[++i];
    else if (k === '--no-odds') a.odds = false;
    else if (k === '--hist') a.hist = argv[++i];
    else throw new Error('知らない引数: ' + k);
  }
  if (!Number.isFinite(a.now)) throw new Error('--now は ISO の時刻');
  if (!(a.maxDays > 0)) throw new Error('--max-days は正の数');
  return a;
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const ctx = loadLabPicks();
  let state = null;
  if (fs.existsSync(a.file)) state = JSON.parse(fs.readFileSync(a.file, 'utf8')); // 壊れていたら止まる（上書きしない）
  else state = newState(strategiesOf(ctx));
  const before = JSON.stringify(state);
  const today = todayJst(a.now);
  const readUp = (ymd) => {
    const day = {};
    for (const k of KINDS) {
      try {
        day[k] = JSON.parse(fs.readFileSync(path.join(a.up, k, ymd + '.json'), 'utf8'))[k] || [];
      } catch (_) {
        day[k] = [];
      }
    }
    return day.programs.length ? day : null;
  };
  const fromHist = historyForms({
    dir: a.hist, since: '2026-11-30', log: console.log,
    repo: 'https://github.com/' + (process.env.GITHUB_REPOSITORY || 'inotaka1979/boatrace-ai'),
  });
  const r = await update(state, {
    ctx, now: a.now, maxDays: a.maxDays, log: console.log,
    trained: trainedTo(fs.readFileSync(path.join(ROOT, 'src', 'analysis', 'l2_weights.js'), 'utf8').slice(0, 4000)),
    getDay: (ymd) => (a.up ? readUp(ymd) : gatherDay(ymd, { today, dataDir: a.data, worker: false })),
    getOdds: (ymd) => (a.odds ? fetchOdds(ymd) : { os: 'error', races: {} }),
    getForm: (ymd) => {
      let st = null;
      try {
        st = formFor(ymd, JSON.parse(fs.readFileSync(path.join(a.data, 'db', 'form.json'), 'utf8')));
      } catch (_) {
        st = null;
      }
      return st || fromHist(ymd);
    },
    warmOf: (ymd) => warmResults(ymd, a.data),
  });
  if (JSON.stringify(state) !== before || !fs.existsSync(a.file)) {
    state.updated_at = new Date(a.now).toISOString();
    fs.mkdirSync(path.dirname(a.file), { recursive: true });
    fs.writeFileSync(a.file + '.tmp', JSON.stringify(state));
    fs.renameSync(a.file + '.tmp', a.file);
  }
  const last = state.days[state.days.length - 1];
  console.log('足した日 ' + r.added.length + '・オッズを足した日 ' + r.odds.length + '・待っている日 ' + state.pending.length
    + ' → 最近 ' + state.all.races + ' レース・締切前オッズ ' + state.pre.races + ' レース（〜' + (last ? last.d : '-') + '）');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    () => process.exit(0), // アプリのタイマーが残るので、明示して終える
    (e) => {
      console.error(String((e && e.stack) || e));
      process.exit(1);
    }
  );
}
