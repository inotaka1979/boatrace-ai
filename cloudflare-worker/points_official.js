// 2026-12-16: 公式の得点率（boatrace.jp の得点率順位のページ）を、アプリが「得点率」の欄を開いた時だけ取って返す。
//
//   利用者の指摘「それだと減点等がわからない」。アプリの得点率は手元の結果からの自前の計算（scripts/build_points.py）で、
//   節ごとの減点（不良航法・待機行動違反・失格など）や、選抜戦の着順点の違いが入らない。公式のページには、それが
//   入った得点率が載っている。
//
//   - GET /api/pointrank?jcd=NN&hd=YYYYMMDD → { ok, rows: [{ no, rank, rate, pts, n }], diag, fetched_at }
//     （ok: false の時は reason と diag。アプリは得点率を出さず、理由を出す）
//   - KV には書かない（無料枠の書込を使わない。2026-12-20 から、最後に取れた表だけは控える = 下の POINTRANK_LAST_PREFIX）。
//     edge に 10 分置き、場ごとに 10 分に 1 ページまでしか取りに行かない。
//     cron も使わない（アプリが欄を開いた時だけ）。
//   - 作業環境から boatrace.jp に繋がらず、ページの実物を見ないで書いた読み方。表の見出しの「得点率」の列の位置で
//     読み、見出しが見つからない・数が読めない時は ok: false と diag（表の数・見出し・読めた行の数）を返す。
//     公開後に /api/pointrank を開けば、何が読めたかを確かめられる。（当初、アプリは自前の計算と大きく食い違う時は使わなかった。追記 2 でやめた）
//   - 取得は正直な bot の UA で 1 ページずつ。拒否（403 / 429）されたら、この isolate では 10 分取りに行かない。
//
// 2026-12-16 追記: 一般戦は boatrace.jp の得点率一覧が「データはありません」（表が無い）。利用者の指摘「江戸川は
//   メニューの中に得点ランキングが出ています。他のサイトもどこかにあります」で、各場のサイトの得点率のページを読む。
//   - boatrace.jp が no_table の時だけ、その場のサイトを読む（source: 'venue'）。&src=venue で場のサイトだけを読む。
//   - ページの場所は場ごとに決め打ち（VENUE_PATH）。diag.venue に読んだ URL・HTTP 状態・文字コードを入れ、
//     公開後に場ごとの形を確かめられるようにする。場のサイトの 403 / 429 では boatrace.jp を休まない。
//
// 2026-12-16 追記 2: 利用者の決定「自前はやめる」。アプリは自前の計算をやめ、ここで読んだ値だけを出す。
//   - 表が 2 つ以上ある時（大村の 12/16、グランプリとグランプリシリーズの同時開催）は、行に表の番号 g を付ける。
//     順位も得点率も表ごとなので、アプリは表ごとに分けて出す。
//   - 行に選手名（name。見出しに「選手名」「ボートレーサー」の列がある時）を足す。「計」の列（得点 − 減点）があれば得点にする。
//   - 見出しが全部 rowspan=2 で 2 段目が無い表（浜名湖）で 1 位の行がずれて抜けていたので、列がそろった行はそのまま読む。
//   - 見出しだけが表の常滑は、本文の文字から読む（得点率 = 得点 ÷ 出走回数 で確かめた並びだけ）。

// 2026-12-20: 利用者の決定「3つとも」（KV の空きで足す案の 3 つ目）。最後に取れた表を KV に控え、公式サイトに断られた・
//   つながらなかった時（レース場のサイトからも取れなかった時）は、その表を「前に取った表」（stale）として返す。
//   大村は、その日の表を朝だけ公式に断られる（12/18・12/19）。
//   - キーは場ごと `pointrank:last:<場>`。{ d: 書いた日 (JST), n: その日に書いた回数, hd, saved_at, out }。
//   - 書くのは、表が読めた時（&src=venue の確かめは除く）で、日付が変わった・中身が変わって 3 時間たった時だけ。
//     場ごとに 1 日 4 回まで（24 場でも 96 回。ふつうはアプリで見る場だけなので 1 日 10〜30 回）。3 日で消える。
//   - 使うのは、同じ日か前の日の表だけ。応答は ok: true のまま stale: { hd, saved_at, reason } を付け、edge には 2 分だけ置く。
//     節が替わった場で前の節の表を出さないよう、アプリが今日の番組表の選手と比べる（series_points.js）。
export const POINTRANK_LAST_PREFIX = 'pointrank:last:';
export const POINTRANK_SAVE_EVERY_MS = 3 * 3600000;
export const POINTRANK_SAVE_MAX_PER_DAY = 4;
const POINTRANK_LAST_TTL_SEC = 3 * 86400;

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
    else if (/^(選手名|氏名|ボートレーサー|選手)$/.test(t) && idx.name === undefined) idx.name = pos;
    else if (/^(計|得点計)$/.test(t) && idx.net === undefined) idx.net = pos;
  });
  return idx;
}

const NUM = /^-?\d+(?:\.\d+)?$/;
function num(s) {
  const t = String(s == null ? '' : s).replace(/[,\s]/g, '');
  return NUM.test(t) ? Number(t) : null;
}

// 選手名（空白をまとめ、長すぎるものは切る。数字だけ・空のものは無し）
// 公式の「ボートレーサー」の列は「4677 片橋　幸貴」の形なので、登録番号を外す
function racerName(t) {
  const s = String(t || '')
    .replace(/(^|\s)\d{4}(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 16);
  return s && !/^[\d\s.-]*$/.test(s) ? s : null;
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

// 本文の文字から読む: 「順位 級別 登録番号 選手名 支部 得点率 得点 (減点) 出走回数 …」の並び。
//   名前・支部の後の最初の小数を得点率とし、続く数が「得点 出走回数」か「得点 減点 出走回数」かは、
//   得点率 = 得点 ÷ 出走回数（減点を引いた得点でも可）で確かめる。合わない並びは読まない。
const CLS = /^[AB][12]$/;
const RATE = /^-?\d{1,2}\.\d{1,2}$/;
const INT = /^-?\d{1,3}$/;
function rateFits(rate, pts, n) {
  return n > 0 && n <= 30 && Math.abs(Math.round((pts / n) * 100) / 100 - rate) < 0.006;
}
function textRows(text) {
  const tk = String(text || '').split(' ');
  const out = [];
  for (let i = 1; i + 2 < tk.length; i++) {
    if (!CLS.test(tk[i]) || !/^\d{4}$/.test(tk[i + 1]) || !/^\d{1,2}$/.test(tk[i - 1])) continue;
    let j = i + 2;
    const stop = Math.min(tk.length, j + 8);
    while (j < stop && !RATE.test(tk[j])) j++;
    if (j >= stop) continue;
    // 名前・支部に数字は無い
    if (tk.slice(i + 2, j).some((w) => /\d/.test(w))) continue;
    const rate = Number(tk[j]);
    const a = INT.test(tk[j + 1] || '') ? Number(tk[j + 1]) : null;
    const b = INT.test(tk[j + 2] || '') ? Number(tk[j + 2]) : null;
    const c = INT.test(tk[j + 3] || '') ? Number(tk[j + 3]) : null;
    let pts = null;
    let n = null;
    if (a !== null && b !== null && rateFits(rate, a, b)) {
      pts = a;
      n = b;
    } else if (a !== null && b !== null && c !== null && (rateFits(rate, a, c) || rateFits(rate, a - Math.abs(b), c))) {
      pts = rateFits(rate, a, c) ? a : a - Math.abs(b);
      n = c;
    }
    if (n === null || rate < -50 || rate > 15) continue;
    const rank = Number(tk[i - 1]);
    out.push({
      no: Number(tk[i + 1]),
      name: null, // 名前と支部の切れ目が分からない（支部も「香 川」の形）
      rank: rank >= 1 && rank <= 99 ? rank : null,
      rate,
      pts,
      n,
    });
  }
  return out;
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
  const used = []; // 行が読めた表の番号（表が 2 つ以上なら行に g を付ける）
  for (let ti = 0; ti < tables.length; ti++) {
    const tbl = tables[ti];
    const trs = rowsOf(tbl);
    // 同じ選手を落とすのは同じ表の中だけ。大村の 12/16〜: トライアル1st で敗退した 6 人は、グランプリの表にも
    //   シリーズの表にも載る（シリーズの表では 1 位など）。表をまたいで落とすと、シリーズの上位が消えていた
    const tseen = new Set();
    const trows = [];
    const g = grid(trs);
    let idx = null;
    let width = 0;
    for (let r = 0; r < trs.length; r++) {
      const cells = trs[r];
      let texts = g[r];
      if (!idx) {
        const h = headerIndex(texts);
        if (h.rate !== undefined) {
          idx = h;
          // 見出しが 2 段で「得点率」が 1 段目にある表（蒲郡: 得減点 の下に 得点・減点・計）は、2 段目の列も足す
          const next = trs[r + 1];
          if (next && next.length && next.every((c) => c.th)) {
            const h2 = headerIndex(g[r + 1]);
            for (const k of Object.keys(h2)) if (idx[k] === undefined) idx[k] = h2[k];
          }
          width = texts.length;
          if (!diag.header) diag.header = texts.slice(0, 30);
        }
        continue;
      }
      if (!cells.length || cells.every((c) => c.th)) continue;
      // 見出しの全部の列に rowspan=2 があり、2 段目が無い表（浜名湖）は、升目だと 1 行目が右へずれる。
      //   見出しと同じ数の列がそろった行は、そのまま読む（rowspan で欠けた行だけ升目で読む）
      if (cells.length === width && cells.every((c) => c.span === 1)) texts = cells.map((c) => c.t);
      diag.rows++;
      const rate = num(texts[idx.rate]);
      const skip = new Set(
        [idx.rate, idx.rank, idx.pts, idx.n, idx.order, idx.net].filter((x) => x !== undefined),
      );
      const no = racerNo(texts, skip);
      if (no === null || rate === null || rate < -50 || rate > 15 || tseen.has(no)) continue;
      tseen.add(no);
      const rank = idx.rank !== undefined ? num(texts[idx.rank]) : null;
      // 「計」（得点 − 減点）があればそれを得点にする（丸亀）
      const net = idx.net !== undefined ? num(texts[idx.net]) : null;
      const pts = net !== null ? net : idx.pts !== undefined ? num(texts[idx.pts]) : null;
      const name = idx.name !== undefined ? racerName(texts[idx.name]) : null;
      let n = idx.n !== undefined ? num(texts[idx.n]) : null;
      // 出走回数の列が無い表は、着順（「3 12」「331」の形）の数字の数を出走回数にする。F や欠場が混じるときは数えない。
      if (idx.n === undefined && idx.order !== undefined) {
        const o = String(texts[idx.order] || '').replace(/\s/g, '');
        n = /^[1-6]+$/.test(o) ? o.length : null;
      }
      trows.push({
        no,
        name,
        rank: rank !== null && rank >= 1 && rank <= 99 && Math.floor(rank) === rank ? rank : null,
        rate,
        pts: pts !== null && Math.abs(pts) <= 300 ? pts : null,
        n: n !== null && n >= 0 && n <= 30 && Math.floor(n) === n ? n : null,
      });
    }
    if (!trows.length) continue;
    // 前の表と同じ選手しかいない表（同じ順位表をもう一度載せたページ）は、別の表として数えない
    if (trows.every((r) => seen.has(r.no))) {
      diag.dup_tables = (diag.dup_tables || 0) + 1;
      continue;
    }
    used.push(ti);
    trows.forEach((r) => {
      seen.add(r.no);
      r.g = used.length - 1;
      rows.push(r);
    });
  }
  // 1 つのページに別々の開催の表が並ぶ時（大村の 12/16: グランプリとグランプリシリーズ）は、順位も得点率も
  //   表ごとなので、行に表の番号 g（0 から）を残す。表が 1 つなら付けない
  if (used.length < 2) rows.forEach((r) => delete r.g);
  diag.groups = used.length;
  // 見出しだけが表で、選手は表の外に並べてある形（常滑）は、本文の文字から読む
  if (diag.header && !rows.length) {
    textRows(text).forEach((row) => {
      if (!seen.has(row.no)) {
        seen.add(row.no);
        rows.push(row);
      }
    });
    if (rows.length) diag.from_text = true;
  }
  diag.read = rows.length;
  if (!diag.with_rate) return { ok: false, reason: 'no_table', rows: [], diag };
  if (!diag.header) return { ok: false, reason: 'no_header', rows: [], diag };
  if (rows.length < 6) return { ok: false, reason: 'few_rows', rows, diag };
  return { ok: true, rows, diag };
}

// 戸田の得点率（2026-12-28）: トップの「得点率」ボタンは、assets/js/point_ranking.js が
//   /xml/kaisai/YYYYMMDD/point_ranking.xml を読んで表を書く。XML は <table> の中に kousin（更新日）・kbn・
//   <record>（rank / toban / name / kyu / syussoukai / tokutenritsu / chaku / tokuten / genten）。kbn が 1（男子・女子）か
//   2（マスターズ・ルーキーズ）の時は、2 つ目の組が <record2>。節の初日のレース前は全員 出走 0・得点率 0.00 なので、データ待ちにする。
function xmlTag(rec, name) {
  const m = new RegExp('<' + name + '\\b[^>]*>([\\s\\S]*?)</' + name + '>', 'i').exec(rec);
  return m ? cellText(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')) : '';
}
export function parsePointRankXml(xml) {
  const src = String(xml || '');
  const diag = { xml: true, kousin: xmlTag(src, 'kousin').slice(0, 20), kbn: xmlTag(src, 'kbn').slice(0, 4), rows: 0, read: 0 };
  const groups = [];
  for (const tag of ['record', 'record2']) {
    const rows = [];
    const seen = new Set();
    const re = new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)</' + tag + '>', 'gi');
    let m;
    while ((m = re.exec(src))) {
      diag.rows++;
      const rec = m[1];
      const no = num(xmlTag(rec, 'toban'));
      const rate = num(xmlTag(rec, 'tokutenritsu'));
      if (no === null || no < 1000 || no > 9999 || rate === null || rate < -50 || rate > 15 || seen.has(no)) continue;
      seen.add(no);
      const rank = num(xmlTag(rec, 'rank'));
      const n = num(xmlTag(rec, 'syussoukai'));
      const tok = num(xmlTag(rec, 'tokuten'));
      const gen = num(xmlTag(rec, 'genten'));
      // 得点は 得点 − 減点（減点は正の数で書いてある）
      const pts = tok !== null ? tok - (gen !== null ? Math.abs(gen) : 0) : null;
      rows.push({
        no,
        name: racerName(xmlTag(rec, 'name')),
        rank: rank !== null && rank >= 1 && rank <= 99 && Math.floor(rank) === rank ? rank : null,
        rate,
        pts: pts !== null && Math.abs(pts) <= 300 ? pts : null,
        n: n !== null && n >= 0 && n <= 30 && Math.floor(n) === n ? n : null,
      });
    }
    if (rows.length) groups.push(rows);
  }
  const rows = [];
  groups.forEach((g, gi) =>
    g.forEach((r) => {
      if (groups.length > 1) r.g = gi;
      rows.push(r);
    })
  );
  diag.groups = groups.length;
  diag.read = rows.length;
  if (!diag.rows) return { ok: false, reason: 'no_table', rows: [], diag };
  // 節の初日のレース前（全員 出走 0）は、まだ表が無いのと同じ
  if (rows.length && rows.every((r) => r.n === 0)) return { ok: false, reason: 'no_data', rows: [], diag };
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
// 得点率のページの場所（2026-12-16、各場のサイトのメニューのリンクと、ページの中身で確かめた。※ は同じ作りの
// サイトからの見込みで、ページはまだ見ていない）。戸田はトップの「得点率」ボタンが XML を読んで書く
// （12/28 に分かった。それまでは venue_no_page）。蒲郡は情報サイトの横のメニューにある（12/17、利用者が教えてくれた）。
// 大村: グランプリの時（12/16）はメニュー→レース情報→得点率ランキングが boatrace.jp の得点率一覧へのリンクだったが、
//   一般戦（12/28 に見た）では場のサイトの /yosou/point.php?day=YYYYMMDD を開く（利用者が教えてくれた）。
// 最初の版はトップページのリンクを辿ったが、本番でそれらの場が全部エラーになった（トップは 100KB を超える）ので、
// 場所を決め打ちにした。
const RANK_A = '/modules/raceinfo/?page=index_tokutenrank';
export const VENUE_PATH = {
  '01': '/modules/raceinfo/?page=index_tokuten', // 桐生「予選得点率情報」
  // 戸田: トップの「得点率」ボタンの中身は、日付のフォルダーの XML（2026-12-28、point_ranking.js で確かめた）
  '02': (hd) => '/xml/kaisai/' + hd + '/point_ranking.xml',
  '03': '/modules/kouryaku/tokutenritsu.php', // 江戸川「得点率ランキング」
  '04': '/asp/htmlmade/heiwajima/rank/rank.htm', // 平和島「予選得点率」
  '05': RANK_A, // 多摩川
  '06': RANK_A, // 浜名湖
  // 蒲郡: 情報サイトの横のメニュー「予選得点率ランキング」。ファイル名に日付が入る（2026-12-17、利用者が場所を
  //   教えてくれた。初日のレース前は「ただいまデータはございません」）
  '07': (hd) => '/asp/gamagori/kyogi/kyogihtml/tokuten_yosen/tokuten_yosen' + hd + '07.htm',
  '08': RANK_A, // 常滑（見出しだけが表で、選手は表の外に並ぶ。本文の文字から読む）
  '09': RANK_A, // 津（節の間はデータ無し）
  10: RANK_A, // 三国
  11: RANK_A, // びわこ（12/16 は表が 0。ページの後から中身を描く作りらしい）
  12: '/asp/htmlmade/suminoe/rank/rank.htm', // 住之江「得点率ランキング」
  13: RANK_A, // 尼崎
  14: RANK_A, // 鳴門
  15: '/asp/htmlmade/marugame/rank/rank.htm', // 丸亀「予選得点率ランキング」
  16: '/asp/htmlmade/kojima/rank/rank.htm', // 児島「得点ランキング」
  17: '/yosen_point_rank.html', // 宮島「予選得点率ランキング」
  18: RANK_A, // 徳山（予選最終日まで）
  19: RANK_A, // 下関
  20: RANK_A, // 若松 ※
  21: RANK_A, // 芦屋
  22: '/modules/raceinfo/?page=index_tokuten', // 福岡「得点率ランキング」
  23: RANK_A, // 唐津「得点率ランキング」
  // 大村「得点率ランキング」。日付を day に入れる（2026-12-28 に見た: 見出し 2 段、得減点の下に 得点・減点・得点計。
  //   賞典除外・途中帰郷の人は得点率の欄が「賞除」「帰郷」なので読まない）
  24: (hd) => '/yosou/point.php?day=' + hd,
};

// 文字コード: content-type か meta の charset。読めない名前は utf-8 にする。
function decodeBody(buf, contentType) {
  const bytes = new Uint8Array(buf);
  let cs = (/charset\s*=\s*["']?([\w-]+)/i.exec(contentType || '') || [])[1];
  if (!cs) {
    let head = '';
    for (let i = 0; i < Math.min(bytes.length, 4096); i++) head += String.fromCharCode(bytes[i]);
    cs = (/<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head) || [])[1];
    // XML の宣言（戸田の point_ranking.xml）
    if (!cs) cs = (/<\?xml[^>]+encoding\s*=\s*["']([\w-]+)/i.exec(head) || [])[1];
  }
  cs = (cs || 'utf-8').toLowerCase();
  try {
    return { text: new TextDecoder(cs).decode(bytes), charset: cs };
  } catch (_) {
    return { text: new TextDecoder('utf-8').decode(bytes), charset: cs + '?utf-8' };
  }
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

const NO_DATA = /(ただいま|現在)?データ(は|が)(ございません|ありません)/;

// boatrace.jp に断られた・つながらなかった理由（場のサイトから取り直す）
const REFUSED = new Set(['http_403', 'http_429', 'blocked', 'fetch_error']);

// 場のサイトの得点率のページを読む → { ok, reason, rows, diag }（diag.venue に読んだ所）
export async function readVenue(jcd, opt, hd) {
  const base = VENUE_BASE[jcd];
  const p0 = VENUE_PATH[jcd];
  const path = typeof p0 === 'function' ? (/^\d{8}$/.test(String(hd)) ? p0(hd) : null) : p0;
  const venue = { url: base && path ? base + path : null, status: null, charset: null };
  if (!venue.url) return { ok: false, reason: 'venue_no_page', rows: [], diag: { venue } };
  try {
    const pg = await getPage(venue.url, opt);
    venue.status = pg.status;
    if (!pg.ok) return { ok: false, reason: 'venue_http_' + pg.status, rows: [], diag: { venue } };
    venue.charset = pg.charset;
    const isXml = /<tokutenritsu\b/i.test(pg.html);
    const p = isXml ? parsePointRankXml(pg.html) : parsePointRank(pg.html);
    // 表がまだ無いページ（蒲郡の初日のレース前「ただいまデータはございません」、戸田の初日のレース前の全員 0 など）は、データ待ちとして返す
    const noData = !p.ok && (p.reason === 'no_data' || NO_DATA.test(pg.html));
    return {
      ok: p.ok,
      reason: noData ? 'venue_no_data' : p.reason ? 'venue_' + p.reason : undefined,
      rows: p.rows,
      diag: { ...p.diag, bytes: pg.html.length, ms: pg.ms, venue },
    };
  } catch (e) {
    const msg = String((e && e.name) || 'error') + ': ' + String((e && e.message) || '');
    return { ok: false, reason: 'venue_fetch_error', rows: [], diag: { error: msg.slice(0, 120), venue } };
  }
}

// ─── /api/pointrank ─────────────────────────────────────────
function jstYmd(ms) {
  const d = new Date(ms + 9 * 3600000);
  return d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0') + String(d.getUTCDate()).padStart(2, '0');
}

// YYYYMMDD の前の日
function prevYmd(hd) {
  const t = Date.UTC(+hd.slice(0, 4), +hd.slice(4, 6) - 1, +hd.slice(6, 8)) - 86400000;
  return jstYmd(t - 9 * 3600000);
}

// 前に取った表を返してよい理由（公式に断られた・つながらなかった、レース場のサイトから読めなかった）。
//   表がまだ無い（no_table / venue_no_data など）は、前の表を出さない（開催していない・節の初日の朝など）
export function staleUsable(reason) {
  return REFUSED.has(reason) || /^venue_(http_|fetch_error$)/.test(String(reason));
}

function rowsSig(rows) {
  return JSON.stringify(rows || []);
}

// 読めた表を控える。書いたら true。KV を読めない時は書かない（その日の回数が分からない）
export async function savePointRankLast(env, jcd, out, nowMs) {
  if (!env || !env.BOATRACE_KV || !out || !out.ok || !Array.isArray(out.rows) || !out.rows.length) return false;
  const key = POINTRANK_LAST_PREFIX + jcd;
  let prev = null;
  try {
    const raw = await env.BOATRACE_KV.get(key);
    prev = raw ? JSON.parse(raw) : null;
  } catch (_) {
    return false;
  }
  const day = jstYmd(nowMs);
  const n = prev && prev.d === day && Number.isFinite(prev.n) ? prev.n : 0;
  if (n >= POINTRANK_SAVE_MAX_PER_DAY) return false;
  if (prev && prev.hd === out.hd && prev.out) {
    if (rowsSig(prev.out.rows) === rowsSig(out.rows)) return false; // 中身が同じ
    const age = nowMs - Date.parse(prev.saved_at || '');
    if (age >= 0 && age < POINTRANK_SAVE_EVERY_MS) return false;
  }
  const doc = { d: day, n: n + 1, hd: out.hd, saved_at: new Date(nowMs).toISOString(), out };
  try {
    await env.BOATRACE_KV.put(key, JSON.stringify(doc), { expirationTtl: POINTRANK_LAST_TTL_SEC });
    return true;
  } catch (_) {
    return false;
  }
}

// 控えた表（同じ日か前の日の分だけ）。無い・読めない時は null
export async function loadPointRankLast(env, jcd, hd) {
  if (!env || !env.BOATRACE_KV) return null;
  let doc;
  try {
    const raw = await env.BOATRACE_KV.get(POINTRANK_LAST_PREFIX + jcd);
    doc = raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
  if (!doc || !doc.out || doc.out.ok !== true || !Array.isArray(doc.out.rows) || !doc.out.rows.length) return null;
  if (doc.hd !== hd && doc.hd !== prevYmd(hd)) return null;
  return doc;
}

export async function handlePointRank(url, ctx, cors, env) {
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
  if (!allowed(now)) return json({ ok: false, reason: 'busy' }, 429, { ...noStore, 'retry-after': '60' });

  const job = (async () => {
    // 1 ページごとに 20 秒まで
    const opt = () => {
      const o = { headers: { 'User-Agent': UA } };
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
        o.signal = AbortSignal.timeout(POINTRANK_TIMEOUT_MS);
      }
      return o;
    };
    const t0 = Date.now();
    let out;
    // 403 / 429 の後の 10 分は boatrace.jp に行かない（場のサイトがある場は、そちらを読む）
    if (!src && Date.now() < _blockedUntil) {
      out = { ok: false, reason: 'blocked', rows: [], diag: {} };
    } else if (!src) {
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
    // 一般戦など boatrace.jp に表が無い時（または &src=venue）は、その場のサイトの得点率のページを読む。
    // boatrace.jp に断られた時・つながらなかった時も、場のサイトから取り直す（2026-12-17、利用者の指示）
    const refused = !!out && REFUSED.has(out.reason);
    if (src === 'venue' || (out && out.reason === 'no_table') || refused) {
      const official = out ? { reason: out.reason, title: out.diag && out.diag.title } : null;
      const v = await readVenue(jcd, opt, hd);
      if (official) v.diag.official = official;
      if (v.ok) {
        out = v;
        out.source = 'venue';
        if (refused) out.official_refused = official.reason;
      } else if (refused) {
        // 場のサイトも読めない時は、公式に断られた理由のまま返す（場のサイトの理由は diag に）
        out.diag.venue = v.diag && v.diag.venue;
        out.diag.venue_reason = v.reason;
      } else {
        out = v;
      }
    }
    if (!out.ok) delete out.rows;
    if (out.ok) delete out.reason;
    out.jcd = jcd;
    out.hd = hd;
    out.fetched_at = new Date().toISOString();
    // 2026-12-20: 読めた表を控える（応答は待たせない）/ 断られた時は、控えた表を返す
    let stale = false;
    if (!src && out.ok && env && env.BOATRACE_KV) {
      const save = savePointRankLast(env, jcd, out, Date.now()).catch(() => false);
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(save);
      else await save;
    } else if (!src && staleUsable(out.reason)) {
      const last = await loadPointRankLast(env, jcd, hd);
      if (last) {
        out = { ...last.out, jcd, hd, stale: { hd: last.hd, saved_at: last.saved_at, reason: out.reason } };
        stale = true;
      }
    }
    const ttl = out.ok && !stale ? POINTRANK_TTL_SEC : POINTRANK_FAIL_TTL_SEC;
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
