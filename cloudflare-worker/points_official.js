// 2026-12-16: 公式の得点率（boatrace.jp の得点率順位のページ）を、アプリが「得点率」の欄を開いた時だけ取って返す。
//
//   利用者の指摘「それだと減点等がわからない」。アプリの得点率は手元の結果からの自前の計算（scripts/build_points.py）で、
//   節ごとの減点（不良航法・待機行動違反・失格など）や、選抜戦の着順点の違いが入らない。公式のページには、それが
//   入った得点率が載っている。
//
//   - GET /api/pointrank?jcd=NN&hd=YYYYMMDD → { ok, rows: [{ no, rank, rate, pts, n }], diag, fetched_at }
//     （ok: false の時は reason と diag。アプリは自前の計算に戻り、理由を表の下に出す）
//   - KV には書かない（無料枠の書込を使わない）。edge に 10 分置き、場ごとに 10 分に 1 ページまでしか取りに行かない。
//     cron も使わない（アプリが欄を開いた時だけ）。
//   - 作業環境から boatrace.jp に繋がらず、ページの実物を見ないで書いた読み方。表の見出しの「得点率」の列の位置で
//     読み、見出しが見つからない・数が読めない時は ok: false と diag（表の数・見出し・読めた行の数）を返す。
//     公開後に /api/pointrank を開けば、何が読めたかを確かめられる。アプリは、自前の計算と大きく食い違う時は使わない。
//   - 取得は正直な bot の UA で 1 ページずつ。拒否（403 / 429）されたら、この isolate では 10 分取りに行かない。
//
// 2026-12-16 追記: 一般戦は boatrace.jp の得点率一覧が「データはありません」（表が無い）。利用者の指摘「江戸川は
//   メニューの中に得点ランキングが出ています。他のサイトもどこかにあります」で、各場のサイトの得点率のページを読む。
//   - boatrace.jp が no_table の時だけ、その場のサイトを読む（source: 'venue'）。&src=venue で場のサイトだけを読む。
//   - ページの場所が分かっている場（VENUE_PATH。今は江戸川）はそこを、ほかはトップページのリンクから「得点」の
//     文字のリンク（同じサイトの中だけ）を探して読む。diag.venue に読んだ URL・見つけたリンク・文字コードを入れ、
//     公開後に場ごとの所在と形を確かめられるようにする。場のサイトの 403 / 429 では boatrace.jp を休まない。

export const POINTRANK_TTL_SEC = 600;
export const POINTRANK_FAIL_TTL_SEC = 120;
export const POINTRANK_BLOCK_PAUSE_MS = 10 * 60000;
export const POINTRANK_MAX_PER_MIN = 20;
const POINTRANK_TIMEOUT_MS = 20000;
const UA = 'Mozilla/5.0 boatrace-scrape-worker/1.2';

let _blockedUntil = 0;
let _log = [];
export function _resetPointRankState() {
  _blockedUntil = 0;
  _log = [];
}

function allowed(nowMs) {
  _log = _log.filter((t) => nowMs - t < 60000 && nowMs >= t);
  if (_log.length >= POINTRANK_MAX_PER_MIN) return false;
  _log.push(nowMs);
  return true;
}

// ─── 表を読む ───────────────────────────────────────────────
const ENT = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };
function cellText(s) {
  return String(s)
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (m) => ENT[m])
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[\s　]+/g, ' ')
    .trim();
}

// 行 → セル [{ t: 文字, span: colspan, rs: rowspan }]（td と th の両方）
function rowCells(trInner) {
  const cells = [];
  const re = /<(td|th)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  let c;
  while ((c = re.exec(trInner))) {
    const span = parseInt((/\bcolspan\s*=\s*"?(\d+)/i.exec(c[2]) || [])[1], 10);
    const rs = parseInt((/\browspan\s*=\s*"?(\d+)/i.exec(c[2]) || [])[1], 10);
    cells.push({
      t: cellText(c[3]),
      span: span > 1 ? Math.min(span, 20) : 1,
      rs: rs > 1 ? Math.min(rs, 20) : 1,
      th: c[1].toLowerCase() === 'th',
    });
  }
  return cells;
}

// 2026-12-16 公開後の確認で、一般戦（江戸川）は表が無く、グランプリは列を読み違えた。実物の形を見るため、
//   応答の diag に「得点率」のある表の最初の行（セルの文字を短く。colspan / rowspan は "|c3" "|r2" で書き足す）と、
//   ページの題名・本文の始めを入れる。公開されている出走の情報だけで、手元の値は入れない。
const SAMPLE_TABLES = 2;
const SAMPLE_ROWS = 8;
const SAMPLE_CELLS = 16;
const SAMPLE_CELL_LEN = 24;
function sampleRows(trs) {
  return trs.slice(0, SAMPLE_ROWS).map((cells) =>
    cells.slice(0, SAMPLE_CELLS).map((c) => {
      let t = c.t.slice(0, SAMPLE_CELL_LEN);
      if (c.th) t = '[' + t + ']';
      if (c.span > 1) t += '|c' + c.span;
      if (c.rs > 1) t += '|r' + c.rs;
      return t;
    }),
  );
}
function pageText(html) {
  const body = String(html || '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<(head|header|nav|footer|title)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ');
  return cellText(body);
}

function pageTitle(html) {
  return cellText((/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(String(html || '')) || [])[1] || '').slice(0, 80);
}

function rowsOf(tableHtml) {
  const out = [];
  const re = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let m;
  while ((m = re.exec(tableHtml))) out.push(rowCells(m[1]));
  return out;
}

// 表を「行 × 列」の升目にする。colspan は横に、rowspan は下の行へ同じ文字を広げる。
// 公式の得点率一覧は見出しが 2 段（1 段目に 順位・登録番号… が rowspan=2、「節間成績」が colspan=4、
// 2 段目に 得点率・着順・得点・減点）なので、升目にしないと 2 段目の「得点率」が 1 列目に見えてしまう。
function grid(trs) {
  const carry = [];
  return trs.map((cells) => {
    const out = [];
    let col = 0;
    const skipCarried = () => {
      while (carry[col] && carry[col].left > 0) {
        out[col] = carry[col].t;
        carry[col].left--;
        col++;
      }
    };
    for (const c of cells) {
      skipCarried();
      for (let i = 0; i < c.span; i++) {
        out[col] = c.t;
        carry[col] = c.rs > 1 ? { t: c.t, left: c.rs - 1 } : null;
        col++;
      }
    }
    for (let k = col; k < carry.length; k++) {
      if (carry[k] && carry[k].left > 0) {
        out[k] = carry[k].t;
        carry[k].left--;
      }
    }
    for (let k = 0; k < out.length; k++) if (out[k] === undefined) out[k] = '';
    return out;
  });
}

// 見出しの升目の行 → 列の位置
function headerIndex(texts) {
  const idx = {};
  texts.forEach((raw, pos) => {
    const t = String(raw).replace(/\s/g, '');
    if (t === '得点率' && idx.rate === undefined) idx.rate = pos;
    else if (/^(順位|順)$/.test(t) && idx.rank === undefined) idx.rank = pos;
    else if (/^(得点|総得点|合計得点)$/.test(t) && idx.pts === undefined) idx.pts = pos;
    else if (/^(出走回数|出走数|出走)$/.test(t) && idx.n === undefined) idx.n = pos;
    else if (/^着順$/.test(t) && idx.order === undefined) idx.order = pos;
  });
  return idx;
}

const NUM = /^-?\d+(?:\.\d+)?$/;
function num(s) {
  const t = String(s == null ? '' : s).replace(/[,\s]/g, '');
  return NUM.test(t) ? Number(t) : null;
}

// 登録番号: 行のどこかにある 4 桁の数（選手名のセルに「4677 片橋幸貴」の形で入っていることもある）
function racerNo(texts, skip) {
  for (let i = 0; i < texts.length; i++) {
    if (skip.has(i)) continue;
    const m = /(?:^|\D)(\d{4})(?:\D|$)/.exec(texts[i]);
    if (m) {
      const n = Number(m[1]);
      if (n >= 1000 && n <= 9999) return n;
    }
  }
  return null;
}

export function parsePointRank(html) {
  const diag = { tables: 0, with_rate: 0, header: null, rows: 0, read: 0 };
  const tables = [];
  const re = /<table\b[^>]*>([\s\S]*?)<\/table>/gi;
  let m;
  while ((m = re.exec(String(html || '')))) {
    diag.tables++;
    if (/得点率/.test(m[1])) tables.push(m[1]);
  }
  diag.with_rate = tables.length;
  diag.title = pageTitle(html);
  const text = pageText(html);
  const at = text.indexOf('得点率');
  diag.text = (at >= 0 ? text.slice(Math.max(0, at - 100), at + 300) : text.slice(0, 400)).trim();
  diag.sample = tables.slice(0, SAMPLE_TABLES).map((tbl) => sampleRows(rowsOf(tbl)));
  const rows = [];
  const seen = new Set();
  for (const tbl of tables) {
    const trs = rowsOf(tbl);
    const g = grid(trs);
    let idx = null;
    for (let r = 0; r < trs.length; r++) {
      const cells = trs[r];
      const texts = g[r];
      if (!idx) {
        const h = headerIndex(texts);
        if (h.rate !== undefined) {
          idx = h;
          if (!diag.header) diag.header = texts.slice(0, 30);
        }
        continue;
      }
      if (!cells.length || cells.every((c) => c.th)) continue;
      diag.rows++;
      const rate = num(texts[idx.rate]);
      const skip = new Set([idx.rate, idx.rank, idx.pts, idx.n, idx.order].filter((x) => x !== undefined));
      const no = racerNo(texts, skip);
      if (no === null || rate === null || rate < -50 || rate > 15 || seen.has(no)) continue;
      seen.add(no);
      const rank = idx.rank !== undefined ? num(texts[idx.rank]) : null;
      const pts = idx.pts !== undefined ? num(texts[idx.pts]) : null;
      let n = idx.n !== undefined ? num(texts[idx.n]) : null;
      // 出走回数の列が無い表は、着順（「3 12」「331」の形）の数字の数を出走回数にする。F や欠場が混じるときは数えない。
      if (idx.n === undefined && idx.order !== undefined) {
        const o = String(texts[idx.order] || '').replace(/\s/g, '');
        n = /^[1-6]+$/.test(o) ? o.length : null;
      }
      rows.push({
        no,
        rank: rank !== null && rank >= 1 && rank <= 99 && Math.floor(rank) === rank ? rank : null,
        rate,
        pts: pts !== null && Math.abs(pts) <= 300 ? pts : null,
        n: n !== null && n >= 0 && n <= 30 && Math.floor(n) === n ? n : null,
      });
    }
  }
  diag.read = rows.length;
  if (!diag.with_rate) return { ok: false, reason: 'no_table', rows: [], diag };
  if (!diag.header) return { ok: false, reason: 'no_header', rows: [], diag };
  if (rows.length < 6) return { ok: false, reason: 'few_rows', rows, diag };
  return { ok: true, rows, diag };
}

// ─── 各場のサイト ───────────────────────────────────────────
// トップページ（scripts/scrape_orig_exhibition.py・worker.js の場のサイトと同じ）
export const VENUE_BASE = {
  '01': 'https://www.kiryu-kyotei.com',
  '02': 'https://www.boatrace-toda.jp',
  '03': 'https://www.boatrace-edogawa.com',
  '04': 'https://www.heiwajima.gr.jp',
  '05': 'https://www.boatrace-tamagawa.com',
  '06': 'https://www.boatrace-hamanako.jp',
  '07': 'https://www.gamagori-kyotei.com',
  '08': 'https://www.boatrace-tokoname.jp',
  '09': 'https://www.boatrace-tsu.com',
  10: 'https://www.boatrace-mikuni.jp',
  11: 'https://www.boatrace-biwako.jp',
  12: 'https://www.boatrace-suminoe.jp',
  13: 'https://www.boatrace-amagasaki.jp',
  14: 'https://www.n14.jp',
  15: 'https://www.marugameboat.jp',
  16: 'https://www.kojimaboat.jp',
  17: 'https://www.boatrace-miyajima.com',
  18: 'https://www.boatrace-tokuyama.jp',
  19: 'https://www.boatrace-shimonoseki.jp',
  20: 'https://www.wmb.jp',
  21: 'https://www.boatrace-ashiya.com',
  22: 'https://www.boatrace-fukuoka.com',
  23: 'https://www.boatrace-karatsu.jp',
  24: 'https://omurakyotei.jp',
};
// 得点率のページの場所が分かっている場（2026-12-16、江戸川のサイトのメニュー「得点率ランキング」で確かめた）
export const VENUE_PATH = {
  '03': '/modules/kouryaku/tokutenritsu.php',
};

// 文字コード: content-type か meta の charset。読めない名前は utf-8 にする。
function decodeBody(buf, contentType) {
  const bytes = new Uint8Array(buf);
  let cs = (/charset\s*=\s*["']?([\w-]+)/i.exec(contentType || '') || [])[1];
  if (!cs) {
    let head = '';
    for (let i = 0; i < Math.min(bytes.length, 4096); i++) head += String.fromCharCode(bytes[i]);
    cs = (/<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head) || [])[1];
  }
  cs = (cs || 'utf-8').toLowerCase();
  try {
    return { text: new TextDecoder(cs).decode(bytes), charset: cs };
  } catch (_) {
    return { text: new TextDecoder('utf-8').decode(bytes), charset: cs + '?utf-8' };
  }
}

// トップページの「得点」の文字のリンク（同じサイトの中だけ）。得点率・得点ランキングを先に。
export function rankLinks(html, pageUrl) {
  const host = new URL(pageUrl).host;
  const out = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(String(html || ''))) && out.length < 10) {
    const text = cellText(m[2]) || cellText((/\balt\s*=\s*"([^"]*)"/i.exec(m[2]) || [])[1] || '');
    if (!/得点/.test(text)) continue;
    const href = (/\bhref\s*=\s*["']([^"']+)["']/i.exec(m[1]) || [])[1];
    if (!href) continue;
    let abs;
    try {
      abs = new URL(href.replace(/&amp;/g, '&'), pageUrl);
    } catch (_) {
      continue;
    }
    if (abs.host !== host || !/^https?:$/.test(abs.protocol)) continue;
    if (out.some((x) => x.href === abs.href)) continue;
    out.push({ text: text.slice(0, 30), href: abs.href });
  }
  const score = (l) => (/得点率|得点ランキング|得点順/.test(l.text) ? 0 : 1);
  return out.sort((a, b) => score(a) - score(b));
}

async function getPage(pageUrl, opt) {
  const t0 = Date.now();
  const res = await fetch(pageUrl, opt());
  const ms = Date.now() - t0;
  if (!res.ok) return { ok: false, status: res.status, ms };
  const buf = await res.arrayBuffer();
  const d = decodeBody(buf, res.headers.get('content-type'));
  return { ok: true, status: res.status, ms, html: d.text, charset: d.charset };
}

// 場のサイトの得点率のページを読む → { ok, reason, rows, diag }（diag.venue に読んだ所）
export async function readVenue(jcd, opt) {
  const base = VENUE_BASE[jcd] || VENUE_BASE[Number(jcd)];
  const venue = { base, url: null, links: null, status: null, charset: null };
  const fail = (reason, diag) => ({ ok: false, reason, rows: [], diag: { ...(diag || {}), venue } });
  if (!base) return fail('venue_unknown');
  try {
    let pageUrl = VENUE_PATH[jcd] ? base + VENUE_PATH[jcd] : null;
    if (!pageUrl) {
      const top = await getPage(base + '/', opt);
      venue.status = top.status;
      if (!top.ok) return fail('venue_http_' + top.status);
      venue.links = rankLinks(top.html, base + '/');
      if (!venue.links.length) return fail('venue_no_link', { title: pageTitle(top.html), text: pageText(top.html).slice(0, 300) });
      pageUrl = venue.links[0].href;
    }
    venue.url = pageUrl;
    const pg = await getPage(pageUrl, opt);
    venue.status = pg.status;
    if (!pg.ok) return fail('venue_http_' + pg.status);
    venue.charset = pg.charset;
    const p = parsePointRank(pg.html);
    return { ok: p.ok, reason: p.reason ? 'venue_' + p.reason : undefined, rows: p.rows, diag: { ...p.diag, bytes: pg.html.length, ms: pg.ms, venue } };
  } catch (e) {
    return fail('venue_fetch_error', { error: String((e && e.name) || 'error') });
  }
}

// ─── /api/pointrank ─────────────────────────────────────────
function jstYmd(ms) {
  const d = new Date(ms + 9 * 3600000);
  return d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0') + String(d.getUTCDate()).padStart(2, '0');
}

export async function handlePointRank(url, ctx, cors) {
  const jcd = url.searchParams.get('jcd') || '';
  const hd = url.searchParams.get('hd') || '';
  const src = url.searchParams.get('src') === 'venue' ? 'venue' : '';
  const json = (obj, status, extra) =>
    new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { 'content-type': 'application/json; charset=utf-8', ...(extra || {}), ...cors },
    });
  const noStore = { 'cache-control': 'no-store' };
  if (!/^(0[1-9]|1\d|2[0-4])$/.test(jcd) || !/^\d{8}$/.test(hd)) return json({ error: 'bad params' }, 400, noStore);
  // 今日と昨日の分だけ（誰でも呼べる口なので、過去の日付を総なめにさせない）
  const now = Date.now();
  if (hd !== jstYmd(now) && hd !== jstYmd(now - 86400000)) return json({ error: 'bad date' }, 400, noStore);
  const cache = typeof caches !== 'undefined' && caches.default ? caches.default : null;
  const cacheKey = new Request(`https://pointrank-cache.invalid/v2?jcd=${jcd}&hd=${hd}&src=${src}`);
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        const h = new Headers(hit.headers);
        h.set('x-cache', 'HIT');
        return new Response(hit.body, { status: hit.status, headers: h });
      }
    } catch (_) {
      /* cache miss と同じ扱い */
    }
  }
  if (!src && now < _blockedUntil) {
    const wait = Math.max(1, Math.ceil((_blockedUntil - now) / 1000));
    return json({ ok: false, reason: 'blocked' }, 503, { ...noStore, 'retry-after': String(wait) });
  }
  if (!allowed(now)) return json({ ok: false, reason: 'busy' }, 429, { ...noStore, 'retry-after': '60' });

  const job = (async () => {
    // 1 ページごとに 20 秒まで（場のサイトはトップと得点率のページの 2 回になることがある）
    const opt = () => {
      const o = { headers: { 'User-Agent': UA } };
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
        o.signal = AbortSignal.timeout(POINTRANK_TIMEOUT_MS);
      }
      return o;
    };
    const t0 = Date.now();
    let out;
    if (!src) {
      try {
        const res = await fetch(`https://www.boatrace.jp/owpc/pc/race/pointrank?jcd=${jcd}&hd=${hd}`, opt());
        const ms = Date.now() - t0;
        if (!res.ok) {
          if (res.status === 403 || res.status === 429) _blockedUntil = Date.now() + POINTRANK_BLOCK_PAUSE_MS;
          out = { ok: false, reason: 'http_' + res.status, rows: [], diag: { status: res.status, ms } };
        } else {
          const html = await res.text();
          const p = parsePointRank(html);
          out = { ok: p.ok, reason: p.reason, rows: p.rows, diag: { ...p.diag, status: res.status, bytes: html.length, ms } };
        }
      } catch (e) {
        out = { ok: false, reason: 'fetch_error', rows: [], diag: { error: String((e && e.name) || 'error'), ms: Date.now() - t0 } };
      }
      if (out.ok) out.source = 'official';
    }
    // 一般戦など boatrace.jp に表が無い時（または &src=venue）は、その場のサイトの得点率のページを読む
    if (src === 'venue' || (out && out.reason === 'no_table')) {
      const official = out ? { reason: out.reason, title: out.diag && out.diag.title } : null;
      out = await readVenue(jcd, opt);
      if (official) out.diag.official = official;
      if (out.ok) out.source = 'venue';
    }
    if (!out.ok) delete out.rows;
    if (out.ok) delete out.reason;
    out.jcd = jcd;
    out.hd = hd;
    out.fetched_at = new Date().toISOString();
    const ttl = out.ok ? POINTRANK_TTL_SEC : POINTRANK_FAIL_TTL_SEC;
    const body = JSON.stringify(out);
    const headers = {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': `public, max-age=${ttl}`,
      'x-cache': 'MISS',
      ...cors,
    };
    if (cache) {
      try {
        await cache.put(cacheKey, new Response(body, { headers }));
      } catch (_) {
        /* cache は best effort */
      }
    }
    return { body, headers };
  })();
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(job.catch(() => {}));
  const r = await job;
  return new Response(r.body, { status: 200, headers: r.headers });
}
