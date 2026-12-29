// 2026-12-15: 裏ページ（lab.html）で選んだ買い方を、全レース同じ条件で比べるための「締切直前のオッズ」の控え。
//
//   利用者の依頼「それだといいのかの比較ができない」→「作って」。アプリが取るオッズは、アプリを開いている間の
//   レースだけなので、買い方ごとに数えるレースがばらばらになっていた。ここでは Worker の毎分の cron のうち
//   5 分に 1 回（分の 1 の位が 2 と 7 の回）、締切まで 2〜6 分のレースのオッズ（単勝・2連単・2連複・3連単・3連複）を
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
//
// 2026-12-25: 控えが 1 日の 6 割ほどしか残らない（12/21〜24 は 624 レース中 361）。利用者の決定「オッズの直しを進める」。
//   - Cloudflare は 1 回の実行で応答を待てる接続が 6 本までで、7 枚目からは順番待ちになる。公式サイトの応答は 1 枚 8〜10 秒
//     なのに、時間切れ（15 秒）は待ち始めた時から数えていたので、同じ回の 2 レース目からのページが時間切れになりやすかった。
//     → 順番は自分で持ち（同時に 6 枚まで = 今までと同じ数）、時間切れは送った時から 25 秒。直前のレースを先に、少し前の単勝は後。
//   - 取れなかったページ（時間切れ・つながらない・5xx）だけ、1 回だけ取り直す。断られたページ（403 / 429）は取り直さず、
//     2 枚断られたら、その回の残りは送らない。取り直しも 1 回 32 枚の内に数える（subrequest のいちばん多い回は変わらない）。
//   - 全部、始めてから 55 秒と、その回でいちばん早い締切の 3 秒前の、早い方までに終える（締切の後のオッズを混ぜない・
//     次の分の cron と重ねない）。残りが 10 秒より短ければ送らない（公式の応答に間に合わない）。
//   - 取れなかった理由を同じ文書に残す（m: {"場-R": {<券種>: 理由}}、s: [送った枚数, そのうち取り直し]）。これで説明できない
//     欠け（263 件のうち少なくとも 117 件）を調べるため。書込は回ごとに 1 件のまま。直前のレースが全部取れなかった回も、
//     理由だけの文書を書く（文書が無い回 = 途中で止まった・書けなかった、と見分ける）。

// 2026-12-27: 取るレースを、締切まで 1〜5 分 → 2〜6 分にずらした。締切まで 1 分のレースは、取り終える前に締切が来て
//   ほとんど残らなかった（12/26 は 25 レースのうち 21 が late とみられる）。回の時刻・ページの数・書込の数は同じ。
//   アプリの _labTickFor は前の式のままだが、前後 2 回の文書も探すので見つかる（test_worker_lab_odds.mjs で確かめる）。

export const LAB_ODDS_EVERY_MIN = 5;
export const LAB_ODDS_PHASE = 2; // 分 % 5 がこの値の回に取る（データ更新の cron = 5 分の区切りとずらす）
export const LAB_ODDS_LEAD_MIN = 2; // 締切まで 2〜6 分のレース（5 分ごとの回で 1 回ずつ当たる）
export const LAB_ODDS_LEAD_MAX = 6;
export const LAB_ODDS_MAX_RACES = 8;
export const LAB_ODDS_EARLY_LEAD_MIN = 11; // 少し前の単勝: 締切まで 11〜15 分のレース（5 分ごとの回で 1 回ずつ当たる）
export const LAB_ODDS_EARLY_LEAD_MAX = 15;
export const LAB_ODDS_EARLY_MAX_RACES = 8;
export const LAB_ODDS_MAX_PAGES = 32; // 1 回に読むページの数（直前 4 枚 × レース + 少し前 1 枚 × レース）
export const LAB_ODDS_TTL_SEC = 14 * 86400;
export const LAB_ODDS_MAX_KEYS = 40;
const PAGES = { win: 'oddstf', exacta: 'odds2tf', trifecta: 'odds3t', trio: 'odds3f' };
export const LAB_ODDS_FETCH_TIMEOUT_MS = 25000; // 1 枚の時間切れ（送った時から）
export const LAB_ODDS_BUDGET_MS = 55000; // 1 回の全部の時間
export const LAB_ODDS_CLOSE_MARGIN_MS = 3000; // いちばん早い締切の、この時間前までに終える
export const LAB_ODDS_MIN_SEND_MS = 10000; // 残りがこれより短ければ送らない
export const LAB_ODDS_CONCURRENCY = 6; // 同時に待つ枚数（Cloudflare の上限と同じ）
export const LAB_ODDS_MAX_REFUSED = 2; // この枚数断られたら、その回の残りは送らない

export function labOddsKey(hd, tickMin) {
  return 'labodds:' + hd + ':' + tickMin;
}

// 締切の分（epoch 分）→ そのレースを取る回の分
export function labTickFor(closeMin) {
  const e = closeMin - LAB_ODDS_LEAD_MIN;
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
// 1 枚。{ html, why }。why = 取れなかった理由:
//   to 時間切れ（25 秒）/ late その回の終わりの時刻が来た / h403 などの HTTP 状態 / net つながらない
async function fetchPage(type, sid, rno, hd, end) {
  const jcd = String(sid).padStart(2, '0');
  const url = `https://www.boatrace.jp/owpc/pc/race/${PAGES[type]}?rno=${rno}&jcd=${jcd}&hd=${hd}`;
  const left = end - Date.now();
  const ac = new AbortController();
  let cut = false;
  const timer = setTimeout(
    () => {
      cut = true;
      ac.abort();
    },
    Math.min(LAB_ODDS_FETCH_TIMEOUT_MS, left)
  );
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 boatrace-scrape-trigger' },
      signal: ac.signal,
    });
    if (!res.ok) return { html: null, why: 'h' + res.status };
    return { html: await res.text(), why: null };
  } catch (_) {
    return { html: null, why: !cut ? 'net' : left < LAB_ODDS_FETCH_TIMEOUT_MS ? 'late' : 'to' };
  } finally {
    clearTimeout(timer);
  }
}

const retryable = (why) => why === 'to' || why === 'net' || /^h5/.test(why || '');

// ページを順に取る。first = 直前のレース（取れなければ 1 回だけ取り直す）、after = 少し前の単勝（first の後・取り直さない）。
//   job = { type, sid, rno, done(html, why) }。done は 1 枚に 1 回。返り値 [送った枚数, そのうち取り直し]
export async function fetchPages(first, after, hd, end) {
  const q1 = first.slice();
  const q2 = after.slice();
  let sent = 0,
    again = 0,
    refused = 0;
  const lane = async () => {
    for (;;) {
      const job = q1.shift() || q2.shift();
      if (!job) return;
      if (refused >= LAB_ODDS_MAX_REFUSED) {
        job.done(null, job.why || 'stop');
        continue;
      }
      if (end - Date.now() < LAB_ODDS_MIN_SEND_MS) {
        job.done(null, job.why || 'late');
        continue;
      }
      sent++;
      if (job.why) again++;
      const r = await fetchPage(job.type, job.sid, job.rno, hd, end);
      if (r.why === 'h403' || r.why === 'h429') refused++;
      // 取り直しは、まだ送っていない分も数えて 32 枚の内
      const room = sent + q1.length + q2.length < LAB_ODDS_MAX_PAGES;
      // 取り直しを送れないまま終わった時は、1 回目の理由 (why) が残る
      if (job.retry && !job.why && retryable(r.why) && room) q1.push({ ...job, why: r.why });
      else job.done(r.html, r.why);
    }
  };
  await Promise.all(Array.from({ length: LAB_ODDS_CONCURRENCY }, lane));
  return [sent, again];
}

// 1 レース分の 4 枚。row = {c: 締切の分, w, x, q, t, r}（取れなかった券種は入れない）、miss = {<券種>: 理由}
//   none = ページは届いたが、オッズを読めなかった
function raceJobs(d, row, miss) {
  const read = {
    win: [['w', parseWin]],
    exacta: [
      ['x', parseExacta],
      ['q', parseQuinella],
    ],
    trifecta: [['t', parseTrifecta]],
    trio: [['r', parseTrio]],
  };
  return Object.keys(read).map((type) => ({
    type,
    sid: d.sid,
    rno: d.rno,
    retry: true,
    done(html, why) {
      for (const [k, parse] of read[type]) {
        let v = null;
        try {
          v = html ? parse(html) : null;
        } catch (_) {
          v = null; // 1 枚が読めなくても、ほかのページは残す
        }
        if (v) row[k] = v;
        else miss[k] = why || 'none';
      }
    },
  }));
}

// この回に取るレース。index = 通知の索引 {r: [[場, R, 締切の分, …]]}（push.js の buildPushIndex）
//   lo〜hi = 締切までの分（既定は直前の 2〜6 分）、max = 取るレースの数
export function labOddsDue(index, tickMin, lo, hi, max) {
  const from = lo == null ? LAB_ODDS_LEAD_MIN : lo;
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

// 毎分の cron から呼ぶ。5 分に 1 回だけ働く。返り値は記録用 { races, got, early, early_got, wrote }（送った枚数は文書の s）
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
  const start = Date.now();
  const miss = {};
  const live = [];
  for (const d of due) {
    const left = d.closeMin * 60000 - LAB_ODDS_CLOSE_MARGIN_MS - start;
    // cron が遅れて、もう間に合わないレース（ほかのレースの時間を縮めないように外す）
    if (left < LAB_ODDS_MIN_SEND_MS) miss[d.sid + '-' + d.rno] = { w: 'late', x: 'late', q: 'late', t: 'late', r: 'late' };
    else live.push({ d, row: { c: d.closeMin }, miss: {} });
  }
  const end = live.reduce(
    (a, x) => Math.min(a, x.d.closeMin * 60000 - LAB_ODDS_CLOSE_MARGIN_MS),
    start + LAB_ODDS_BUDGET_MS
  );
  const e = {};
  // 1 レース目の 4 枚から順に送る（1 レース分がそろわないと使えないので、レースごとにまとめる）
  const first = live.flatMap((x) => raceJobs(x.d, x.row, x.miss));
  const after = early.map((d) => ({
    type: 'win',
    sid: d.sid,
    rno: d.rno,
    done(html) {
      const w = html ? parseWin(html) : null;
      if (w) e[d.sid + '-' + d.rno] = { c: d.closeMin, w };
    },
  }));
  const pages = await fetchPages(first, after, hd, end);
  const doc = { v: 1, at: Date.now(), r: {}, s: pages };
  for (const x of live) {
    const k = x.d.sid + '-' + x.d.rno;
    if (Object.keys(x.row).length > 1) doc.r[k] = x.row;
    if (Object.keys(x.miss).length) miss[k] = x.miss;
  }
  out.got = Object.keys(doc.r).length;
  out.early_got = Object.keys(e).length;
  if (out.early_got) doc.e = e;
  if (Object.keys(miss).length) doc.m = miss;
  if (!due.length && !out.early_got) return out;
  await env.BOATRACE_KV.put(labOddsKey(hd, tickMin), JSON.stringify(doc), { expirationTtl: LAB_ODDS_TTL_SEC });
  out.wrote = true;
  return out;
}

// 2026-12-29: 読み出し口が KV の無料枠（読み取り 1 日 10 万回）を使い切らないようにする。1 回の呼び出しで 40 個読むので、
//   2,500 回呼ばれると、番組・予想・結果の配信ごと止まっていた。
//   - 回の分は、控えがありうるもの（5 分ごとの回・残っている日・その日付）だけを読む
//   - 読んだ控えは、同じ実行環境の中に覚えておく（控えは書いたら変わらない。無かった分は、書かれるかもしれない間は短く）
//   - 1 つの実行環境で 1 時間に読むのは LAB_ODDS_READS_PER_HOUR 個まで（超えたら 429。アプリも表の更新も後でやり直す）
//   Cloudflare は実行環境を複数動かすので全体の上限ではないが、同じ所から大量に呼ばれる時はほぼ 1 つに集まる。
export const LAB_ODDS_READS_PER_HOUR = 2000;
const LAB_ODDS_MEM_MAX = 400;
const labMem = new Map(); // 鍵 → { v: 文字列 | null, until: ms }
let labReads = { from: 0, n: 0 };
export function resetLabOddsMemory() {
  labMem.clear();
  labReads = { from: 0, n: 0 };
}
/** 控えがありうる回か。now = ms */
export function labTickValid(t, hd, now) {
  const ms = t * 60000;
  return (
    t % LAB_ODDS_EVERY_MIN === LAB_ODDS_PHASE &&
    ms > now - LAB_ODDS_TTL_SEC * 1000 - 86400000 &&
    ms < now + 3600000 &&
    jstYmd(ms) === hd
  );
}

// GET /api/lab-odds?hd=YYYYMMDD&t=<分>,<分>,…
export async function handleLabOdds(env, url, cors) {
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=60', ...cors };
  const hd = url.searchParams.get('hd') || '';
  const asked = (url.searchParams.get('t') || '').split(',').filter((x) => /^\d{7,9}$/.test(x));
  if (!/^\d{8}$/.test(hd) || !asked.length) {
    return new Response(JSON.stringify({ error: 'bad params' }), { status: 400, headers });
  }
  const now = Date.now();
  const ts = [...new Set(asked)].filter((x) => labTickValid(+x, hd, now)).slice(0, LAB_ODDS_MAX_KEYS);
  if (!env || !env.BOATRACE_KV) return new Response(JSON.stringify({ error: 'kv' }), { status: 503, headers });
  const docs = {};
  const need = ts.filter((t) => !(labMem.has(labOddsKey(hd, t)) && labMem.get(labOddsKey(hd, t)).until > now));
  if (now - labReads.from >= 3600000) labReads = { from: now, n: 0 };
  if (labReads.n + need.length > LAB_ODDS_READS_PER_HOUR) {
    return new Response(JSON.stringify({ error: 'busy' }), {
      status: 429,
      headers: { ...headers, 'cache-control': 'no-store', 'retry-after': '600' },
    });
  }
  labReads.n += need.length;
  const read = new Set(need);
  const vals = await Promise.all(
    ts.map((t) => {
      const k = labOddsKey(hd, t);
      if (!read.has(t)) return labMem.get(k).v;
      return env.BOATRACE_KV.get(k).then(
        (v) => {
          // 書き終えた後の回（10 分前より前）は変わらない。それより新しい「無い」は 1 分だけ覚える
          const settled = v || t * 60000 < now - 600000;
          labMem.delete(k);
          labMem.set(k, { v: v || null, until: now + (settled ? 3600000 : 60000) });
          if (labMem.size > LAB_ODDS_MEM_MAX) labMem.delete(labMem.keys().next().value);
          return v;
        },
        () => undefined
      );
    })
  );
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
  // 2026-12-29: 1 つでも読めなければ 503。一部だけを 200 で返すと、アプリは「サーバーが取れなかった」と記録して数えなくなる
  if (failed) {
    return new Response(JSON.stringify({ error: 'kv' }), { status: 503, headers: { ...headers, 'cache-control': 'no-store' } });
  }
  return new Response(JSON.stringify({ hd, docs }), { headers });
}
