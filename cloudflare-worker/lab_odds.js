// 2026-12-15: 裏ページ（lab.html）で選んだ買い方を、全レース同じ条件で比べるための「締切直前のオッズ」の控え。
//
//   利用者の依頼「それだといいのかの比較ができない」→「作って」。アプリが取るオッズは、アプリを開いている間の
//   レースだけなので、買い方ごとに数えるレースがばらばらになっていた。ここでは Worker の毎分の cron のうち
//   5 分に 1 回（分の 1 の位が 2 と 7 の回）、締切まで 1〜5 分のレースのオッズ（単勝・2連単・2連複・3連単・3連複）を
//   boatrace.jp から取り、KV に 1 回分まとめて置く（labodds:<日付>:<分>）。アプリ（src/reporting/lab_picks.js の
//   _labArchivePass）は、締切の時点で作った予想と、このオッズで、選んだ買い方を全部同じレースで判定する。
//
//   - KV の書込は 5 分に 1 回まで（締切の近いレースがある回だけ。レースは朝 8 時半〜夜 9 時なので 1 日 150 回ほど）。本体と共用の
//     無料枠 1,000 回/日を使いすぎないよう、レースごとではなく回ごとにまとめる。14 日で消える（2026-12-20 まで 3 日）。
//   - 1 回に取るのは 8 レースまで（ページは 4 枚ずつ = 32 件。無料プランの subrequest 50 件の内）。締切の近い順。
//   - 表の読み方は、アプリの assets/app.js（_parseWinHtml / _parseExactaHtml / _parseTrifectaHtml /
//     _oddsQuinellaFromRows / _oddsTrioFromRows）と同じ。DOM が無いので、表の td を正規表現で拾う。
//     キーはアプリの oddsData と同じ形: 単勝 '1'、2連単 '1-2'、2連複 '1-2'（小さい順）、3連単 '1-2-3'、3連複 '1-2-3'（小さい順）。
//   - 配る: GET /api/lab-odds?hd=YYYYMMDD&t=<分>,<分>,…（40 個まで）→ { docs: { <分>: 文書 } }。
//
// 2026-12-20: 利用者の決定「3つとも」（KV の空きで足す案）。
//   - 控えを残す日数を 3 日 → 14 日にする（LAB_ODDS_TTL_SEC。アプリの LAB_ARCHIVE_DAYS も同じ）。
//     裏ページを 3 日開かないと、そのあいだのレースが比べられなかった。KV の書込は増えない（期限が延びるだけ）。
//   - 同じ回の文書に、締切まで 11〜15 分のレースの単勝オッズも入れる（e。オッズの動き = 直前に売れた艇を調べる材料）。
//     取るのは単勝のページだけで 8 レースまで。ただし 1 回に読むページは、直前の分と合わせて 32 枚まで（今までの
//     いちばん多い回と同じ。直前のレースが 7 レース以上ある回は、少し前の分を減らす）。無料プランの CPU 時間（10ms）に
//     いちばん重い回が今より重くならないようにするため（ページを読む時間は、単勝 1 枚が 4 券種の 1 レース分の約 1 割）。
//     subrequest も 32 件 + 毎分の通知 6 件で、50 件の内。書込は回ごとに 1 件のまま。直前のレースが無く、少し前のレース
//     だけがある回（朝の最初のレースの前など、1 日に数回）だけ、書込が増える。

export const LAB_ODDS_EVERY_MIN = 5;
export const LAB_ODDS_PHASE = 2; // 分 % 5 がこの値の回に取る（データ更新の cron = 5 分の区切りとずらす）
export const LAB_ODDS_LEAD_MAX = 5; // 締切まで 1〜5 分のレース
export const LAB_ODDS_MAX_RACES = 8;
export const LAB_ODDS_EARLY_LEAD_MIN = 11; // 少し前の単勝: 締切まで 11〜15 分のレース（5 分ごとの回で 1 回ずつ当たる）
export const LAB_ODDS_EARLY_LEAD_MAX = 15;
export const LAB_ODDS_EARLY_MAX_RACES = 8;
export const LAB_ODDS_MAX_PAGES = 32; // 1 回に読むページの数（直前 4 枚 × レース + 少し前 1 枚 × レース）
export const LAB_ODDS_TTL_SEC = 14 * 86400;
export const LAB_ODDS_MAX_KEYS = 40;
const PAGES = { win: 'oddstf', exacta: 'odds2tf', trifecta: 'odds3t', trio: 'odds3f' };
const FETCH_TIMEOUT_MS = 15000;

export function labOddsKey(hd, tickMin) {
  return 'labodds:' + hd + ':' + tickMin;
}

// 締切の分（epoch 分）→ そのレースを取った回の分。アプリの _labTickFor と同じ式
export function labTickFor(closeMin) {
  const e = closeMin - 1;
  return e - ((((e - LAB_ODDS_PHASE) % LAB_ODDS_EVERY_MIN) + LAB_ODDS_EVERY_MIN) % LAB_ODDS_EVERY_MIN);
}

function jstYmd(ms) {
  const d = new Date(ms + 9 * 3600000);
  return d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0') + String(d.getUTCDate()).padStart(2, '0');
}

// ─── 表を読む ───────────────────────────────────────────────
const ENT = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };
function cellText(s) {
  return String(s)
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (m) => ENT[m])
    .replace(/\s+/g, ' ')
    .trim();
}

// オッズの欄（td.oddsPoint）を含む表。[{attrs, body}]
export function oddsTables(html) {
  const out = [];
  const re = /<table\b([^>]*)>([\s\S]*?)<\/table>/gi;
  let m;
  while ((m = re.exec(String(html || '')))) {
    if (/\boddsPoint\b/.test(m[2])) out.push({ attrs: m[1], body: m[2] });
  }
  return out;
}

// 表 → 行ごとの td の並び {t: 文字, p: oddsPoint か, f: is-fs14 か}。アプリの _oddsTableRows と同じ（tbody の行だけ）
export function tableRows(body) {
  const rows = [];
  const parts = [];
  const tb = /<tbody\b[^>]*>([\s\S]*?)<\/tbody>/gi;
  let m;
  while ((m = tb.exec(body))) parts.push(m[1]);
  for (const part of parts) {
    const tr = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let r;
    while ((r = tr.exec(part))) {
      const cells = [];
      const td = /<td\b([^>]*)>([\s\S]*?)<\/td>/gi;
      let c;
      while ((c = td.exec(r[1]))) {
        const cls = (/\bclass\s*=\s*"([^"]*)"/i.exec(c[1]) || [])[1] || '';
        cells.push({ t: cellText(c[2]), p: /\boddsPoint\b/.test(cls), f: /\bis-fs14\b/.test(cls) });
      }
      rows.push(cells);
    }
  }
  return rows;
}

function num(t) {
  const v = parseFloat(String(t == null ? '' : t).replace(/,/g, ''));
  return v > 0 && isFinite(v) ? v : null;
}
function isPoint(cell) {
  return !!cell && (cell.p || /^\d+\.\d/.test(cell.t));
}
const done = (o) => (Object.keys(o).length ? o : null);

// 単勝（oddstf の 1 つ目の表 = class に is-w495。無ければオッズの表の 1 つ目）
export function parseWin(html) {
  const re = /<table\b([^>]*)>([\s\S]*?)<\/table>/gi;
  let m,
    body = null;
  while ((m = re.exec(String(html || '')))) {
    if (/\bis-w495\b/.test(m[1])) {
      body = m[2];
      break;
    }
  }
  if (body == null) {
    const t = oddsTables(html);
    if (!t.length) return null;
    body = t[0].body;
  }
  const odds = {};
  for (const cells of tableRows(body)) {
    if (cells.length < 3) continue;
    const boat = parseInt(cells[0].t, 10);
    let val = cells[2].t;
    if (val.indexOf('-') >= 0 && val.indexOf('.') >= 0) val = val.split('-')[0];
    const v = num(val);
    if (boat >= 1 && boat <= 6 && v) odds[boat] = v;
  }
  return done(odds);
}

// 2連単（odds2tf のオッズの表の 1 つ目。行 = 12 欄 = 6 列 × (2着, オッズ)、列 = 1着）
export function parseExacta(html) {
  const t = oddsTables(html);
  if (!t.length) return null;
  const odds = {};
  for (const cells of tableRows(t[0].body)) {
    if (cells.length !== 12) continue;
    for (let col = 0; col < 6; col++) {
      const ni = parseInt(cells[col * 2].t, 10);
      const cv = cells[col * 2 + 1];
      if (!cv.p) continue;
      const v = num(cv.t);
      const ichi = col + 1;
      if (ni >= 1 && ni <= 6 && ichi !== ni && v) odds[ichi + '-' + ni] = v;
    }
  }
  return done(odds);
}

// 2連複（odds2tf のオッズの表の最後。2 つ以上ある時だけ）。キーは小さい順
export function parseQuinella(html) {
  const t = oddsTables(html);
  if (t.length < 2) return null;
  const odds = {};
  tableRows(t[t.length - 1].body).forEach((cells, ri) => {
    if (!cells.length || cells.length % 2) return;
    for (let col = 0; col * 2 + 1 < cells.length; col++) {
      const a = col + 1;
      let b = parseInt(cells[col * 2].t, 10);
      if (isNaN(b)) b = ri + 2;
      const cv = cells[col * 2 + 1];
      if (!(a >= 1 && a < b && b <= 6) || !isPoint(cv)) continue;
      const v = num(cv.t);
      if (v) odds[a + '-' + b] = v;
    }
  });
  return done(odds);
}

// 3連単（odds3t のオッズの表の 1 つ目。各グループの先頭行 = 18 欄 (2着, 3着, オッズ)、続く行 = 12 欄 (3着, オッズ)）
export function parseTrifecta(html) {
  const t = oddsTables(html);
  if (!t.length) return null;
  const odds = {};
  const sec = [null, null, null, null, null, null];
  for (const cells of tableRows(t[0].body)) {
    const n = cells.length;
    let stride, offSan, offOdds, upd;
    if (n === 18) [stride, offSan, offOdds, upd] = [3, 1, 2, true];
    else if (n === 12) [stride, offSan, offOdds, upd] = [2, 0, 1, false];
    else continue;
    for (let col = 0; col < 6; col++) {
      const base = col * stride;
      if (upd) {
        const n0 = parseInt(cells[base].t, 10);
        sec[col] = isNaN(n0) ? null : n0;
      }
      const san = parseInt(cells[base + offSan].t, 10);
      const cv = cells[base + offOdds];
      if (!cv.p) continue;
      const v = num(cv.t);
      const ichi = col + 1,
        ni = sec[col];
      if (ni == null || isNaN(san)) continue;
      if (ni >= 1 && ni <= 6 && san >= 1 && san <= 6 && ichi !== ni && ichi !== san && ni !== san && v) {
        odds[ichi + '-' + ni + '-' + san] = v;
      }
    }
  }
  return done(odds);
}

// 3連複（odds3f のオッズの表の最後）。キーは小さい順
export function parseTrio(html) {
  const t = oddsTables(html);
  if (!t.length) return null;
  const rows = tableRows(t[t.length - 1].body);
  const odds = {};
  const hasFs = rows.some((cells) => cells.some((c) => c.f));
  const cur = [null, null, null, null, null, null];
  for (const cells of rows) {
    const n = cells.length;
    if (!n) continue;
    const start = hasFs ? cells[0].f : n === 18;
    const stride = start ? 3 : 2;
    if (!start && n % 2) continue;
    for (let col = 0; col < 6 && (col + 1) * stride <= n; col++) {
      const base = col * stride;
      if (start) {
        const b0 = parseInt(cells[base].t, 10);
        cur[col] = isNaN(b0) ? null : b0;
      }
      const a = col + 1,
        b = cur[col];
      const c = parseInt(cells[base + stride - 2].t, 10);
      const cv = cells[base + stride - 1];
      if (b == null || isNaN(c) || !(a < b && b < c && c <= 6) || !isPoint(cv)) continue;
      const v = num(cv.t);
      if (v) odds[a + '-' + b + '-' + c] = v;
    }
  }
  return done(odds);
}

// ─── 取る ──────────────────────────────────────────────────
async function fetchPage(type, sid, rno, hd) {
  const jcd = String(sid).padStart(2, '0');
  const url = `https://www.boatrace.jp/owpc/pc/race/${PAGES[type]}?rno=${rno}&jcd=${jcd}&hd=${hd}`;
  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ac ? setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS) : null;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 boatrace-scrape-trigger' },
      signal: ac ? ac.signal : undefined,
    });
    if (!res.ok) return null;
    return await res.text();
  } catch (_) {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// 1 レース分。{c: 締切の分, w, x, q, t, r}（取れなかった券種は入れない）。1 つも取れなければ null
export async function captureRace(sid, rno, hd, closeMin) {
  const [win, ex, tri, trio] = await Promise.all([
    fetchPage('win', sid, rno, hd),
    fetchPage('exacta', sid, rno, hd),
    fetchPage('trifecta', sid, rno, hd),
    fetchPage('trio', sid, rno, hd),
  ]);
  const o = { c: closeMin };
  const put = (k, v) => {
    if (v) o[k] = v;
  };
  if (win) put('w', parseWin(win));
  if (ex) {
    put('x', parseExacta(ex));
    put('q', parseQuinella(ex));
  }
  if (tri) put('t', parseTrifecta(tri));
  if (trio) put('r', parseTrio(trio));
  return Object.keys(o).length > 1 ? o : null;
}

// 少し前の単勝だけ。{c: 締切の分, w}。取れなければ null
export async function captureEarlyWin(sid, rno, hd, closeMin) {
  const html = await fetchPage('win', sid, rno, hd);
  const w = html ? parseWin(html) : null;
  return w ? { c: closeMin, w } : null;
}

// この回に取るレース。index = 通知の索引 {r: [[場, R, 締切の分, …]]}（push.js の buildPushIndex）
//   lo〜hi = 締切までの分（既定は直前の 1〜5 分）、max = 取るレースの数
export function labOddsDue(index, tickMin, lo, hi, max) {
  const from = lo == null ? 1 : lo;
  const to = hi == null ? LAB_ODDS_LEAD_MAX : hi;
  const rows = index && Array.isArray(index.r) ? index.r : [];
  const out = [];
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const lead = row[2] - tickMin;
    if (lead >= from && lead <= to) out.push({ sid: row[0], rno: row[1], closeMin: row[2] });
  }
  out.sort((a, b) => a.closeMin - b.closeMin || a.sid - b.sid || a.rno - b.rno);
  return out.slice(0, max == null ? LAB_ODDS_MAX_RACES : max);
}

// 締切まで 11〜15 分のレース（少し前の単勝を取る分）
export function labOddsEarlyDue(index, tickMin) {
  return labOddsDue(index, tickMin, LAB_ODDS_EARLY_LEAD_MIN, LAB_ODDS_EARLY_LEAD_MAX, LAB_ODDS_EARLY_MAX_RACES);
}

// 毎分の cron から呼ぶ。5 分に 1 回だけ働く。返り値は記録用 { races, got, early, early_got, wrote }
export async function labOddsTick(env, scheduledTime, indexKey) {
  const out = { races: 0, got: 0, early: 0, early_got: 0, wrote: false };
  const nowMs = typeof scheduledTime === 'number' && scheduledTime > 0 ? scheduledTime : Date.now();
  const tickMin = Math.floor(nowMs / 60000);
  if (((tickMin % LAB_ODDS_EVERY_MIN) + LAB_ODDS_EVERY_MIN) % LAB_ODDS_EVERY_MIN !== LAB_ODDS_PHASE) return null;
  if (!env || !env.BOATRACE_KV) return out;
  let index = null;
  try {
    const raw = await env.BOATRACE_KV.get(indexKey);
    index = raw ? JSON.parse(raw) : null;
  } catch (_) {
    return out;
  }
  const due = labOddsDue(index, tickMin);
  // 少し前の分は、直前の分を読んだ残りのページ数まで
  const early = labOddsEarlyDue(index, tickMin).slice(0, Math.max(0, LAB_ODDS_MAX_PAGES - 4 * due.length));
  out.races = due.length;
  out.early = early.length;
  if (!due.length && !early.length) return out;
  const hd = jstYmd(nowMs);
  const [got, gotE] = await Promise.all([
    Promise.all(due.map((d) => captureRace(d.sid, d.rno, hd, d.closeMin).catch(() => null))),
    Promise.all(early.map((d) => captureEarlyWin(d.sid, d.rno, hd, d.closeMin).catch(() => null))),
  ]);
  const doc = { v: 1, at: Date.now(), r: {} };
  due.forEach((d, i) => {
    if (got[i]) doc.r[d.sid + '-' + d.rno] = got[i];
  });
  const e = {};
  early.forEach((d, i) => {
    if (gotE[i]) e[d.sid + '-' + d.rno] = gotE[i];
  });
  out.got = Object.keys(doc.r).length;
  out.early_got = Object.keys(e).length;
  if (out.early_got) doc.e = e;
  if (!out.got && !out.early_got) return out;
  await env.BOATRACE_KV.put(labOddsKey(hd, tickMin), JSON.stringify(doc), { expirationTtl: LAB_ODDS_TTL_SEC });
  out.wrote = true;
  return out;
}

// GET /api/lab-odds?hd=YYYYMMDD&t=<分>,<分>,…
export async function handleLabOdds(env, url, cors) {
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=60', ...cors };
  const hd = url.searchParams.get('hd') || '';
  const ts = (url.searchParams.get('t') || '')
    .split(',')
    .filter((x) => /^\d{7,9}$/.test(x))
    .slice(0, LAB_ODDS_MAX_KEYS);
  if (!/^\d{8}$/.test(hd) || !ts.length) {
    return new Response(JSON.stringify({ error: 'bad params' }), { status: 400, headers });
  }
  if (!env || !env.BOATRACE_KV) return new Response(JSON.stringify({ error: 'kv' }), { status: 503, headers });
  const docs = {};
  const vals = await Promise.all(ts.map((t) => env.BOATRACE_KV.get(labOddsKey(hd, t)).catch(() => undefined)));
  let failed = false;
  ts.forEach((t, i) => {
    const v = vals[i];
    if (v === undefined) {
      failed = true;
      return;
    }
    if (!v) return;
    try {
      docs[t] = JSON.parse(v);
    } catch (_) {
      /* 壊れた文書は無いものとして扱う */
    }
  });
  if (failed && !Object.keys(docs).length) {
    return new Response(JSON.stringify({ error: 'kv' }), { status: 503, headers });
  }
  return new Response(JSON.stringify({ hd, docs }), { headers });
}
