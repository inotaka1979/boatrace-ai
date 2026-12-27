/**
 * 裏ページ（lab.html）の集計（2026-12-15）
 *
 * assets/lab.js の labAggregate（条件で絞って足す）・labRoiCI（回収率と 95% の幅の目安）・labMonthly（月ごと）を、
 * 小さな作り物のデータで 1 レースずつ数えた答えと比べる。data/lab/bet_compare.json があれば形も確かめる。
 * 2026-12-24: 「最近」の表（data/lab/recent.json）の読み方・足した日の一覧・画面の切り替え（作り物の DOM で動かす）。
 *
 *   node scripts/tests/test_lab_page.js
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const lab = require(path.join(ROOT, 'assets', 'lab.js'));

let pass = 0,
  fail = 0;
function t(name, fn) {
  try {
    fn();
    console.log('  PASS:', name);
    pass++;
  } catch (e) {
    console.log('  FAIL:', name, '\n    ', e.message);
    fail++;
  }
}
function near(a, b, msg, tol) {
  assert.ok(Math.abs(a - b) <= (tol || 1e-9), msg + ': ' + a + ' ≠ ' + b);
}

// 作り物のレース。買い方 0 = 毎回 3 点（点数が決まっている）、買い方 1 = レースで点数が変わる（0 点 = 買わない）
const STAKE = 100;
const races = [];
let seed = 7;
function rnd() {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
}
for (let i = 0; i < 400; i++) {
  const stadium = 1 + (i % 3);
  const month = ['202501', '202502', '202503'][i % 3 === 0 ? 0 : i % 2 ? 1 : 2];
  const type = ['honmei', 'middle', 'ana'][Math.floor(rnd() * 3)];
  const fixedHit = rnd() < 0.55;
  const varPts = Math.floor(rnd() * 5); // 0〜4 点
  const varHit = varPts > 0 && rnd() < 0.3;
  races.push({
    stadium,
    month,
    type,
    s: [
      { pts: 3, hit: fixedHit ? 1 : 0, pay: fixedHit ? 100 * (1 + Math.floor(rnd() * 3)) : 0 },
      { pts: varPts, hit: varHit ? 1 : 0, pay: varHit ? 100 * (2 + Math.floor(rnd() * 20)) : 0 },
    ],
  });
}

// bet_compare.py と同じ形に詰める（マス = 場 × 月 × 判定）
function pack(list) {
  const stadiums = [1, 2, 3];
  const months = ['202501', '202502', '202503'];
  const types = ['honmei', 'middle', 'ana'];
  const cells = new Map();
  list.forEach((r) => {
    const key = [stadiums.indexOf(r.stadium), months.indexOf(r.month), types.indexOf(r.type)].join(',');
    if (!cells.has(key))
      cells.set(key, [
        [0, 0, 0, 0, 0],
        [0, 0, 0, 0, 0, 0, 0],
      ]);
    const c = cells.get(key);
    r.s.forEach((x, k) => {
      if (x.pts === 0) return;
      const a = c[k];
      a[0] += 1;
      a[1] += x.pts;
      a[2] += x.hit;
      a[3] += x.pay;
      a[4] += (x.pay * x.pay) / 1e4;
      if (k === 1) {
        a[5] += x.pts * x.pts;
        a[6] += x.pay * x.pts;
      }
    });
  });
  const rows = [];
  cells.forEach((c, key) => {
    const [a, b, d] = key.split(',').map(Number);
    rows.push([a, b, d, c]);
  });
  return {
    version: 2,
    stake: STAKE,
    strategies: [
      { id: 'FIX', label: '固定 3 点' },
      { id: 'VAR', label: '点数が変わる' },
    ],
    stadiums,
    months,
    types,
    rows,
  };
}
const data = pack(races);

// 1 レースずつ数えた答え
function direct(f, k) {
  const sel = races.filter(
    (r) =>
      (!f.stadium || r.stadium === f.stadium) &&
      (!f.from || r.month >= f.from) &&
      (!f.to || r.month <= f.to) &&
      (!f.types || f.types.indexOf(r.type) >= 0) &&
      r.s[k].pts > 0
  );
  const S = sel.reduce((a, r) => a + r.s[k].pts * STAKE, 0);
  const pay = sel.reduce((a, r) => a + r.s[k].pay, 0);
  const hits = sel.reduce((a, r) => a + r.s[k].hit, 0);
  const roi = pay / S;
  const n = sel.length;
  const ss = sel.reduce((a, r) => a + Math.pow(r.s[k].pay - roi * r.s[k].pts * STAKE, 2), 0);
  const se = Math.sqrt((ss * n) / (n - 1)) / S;
  return { races: n, pts: S / STAKE, hits, pay, roi, lo: roi - 1.96 * se, hi: roi + 1.96 * se };
}

const FILTERS = [
  {},
  { stadium: 2 },
  { from: '202502' },
  { to: '202502', stadium: 3 },
  { types: ['honmei'] },
  { types: ['middle', 'ana'], from: '202501', to: '202501' },
];

console.log('[条件で絞って足す]');
FILTERS.forEach((f) => {
  t('labAggregate ' + JSON.stringify(f) + ': レース・点数・的中・払戻が 1 レースずつ数えた数と同じ', () => {
    const got = lab.labAggregate(data, f);
    [0, 1].forEach((k) => {
      const d = direct(f, k);
      assert.strictEqual(got[k].races, d.races, '買い方 ' + k + ' のレース数');
      assert.strictEqual(got[k].pts, d.pts, '買い方 ' + k + ' の点数');
      assert.strictEqual(got[k].hits, d.hits, '買い方 ' + k + ' の的中');
      assert.strictEqual(got[k].pay, d.pay, '買い方 ' + k + ' の払戻');
    });
  });
});

console.log('[回収率と幅の目安]');
FILTERS.forEach((f) => {
  t(
    'labRoiCI ' + JSON.stringify(f) + ': 回収率と 95% の幅が 1 レースずつの計算と同じ（固定の点数も、変わる点数も）',
    () => {
      const got = lab.labAggregate(data, f);
      [0, 1].forEach((k) => {
        const d = direct(f, k);
        const ci = lab.labRoiCI(got[k], STAKE);
        near(ci.roi, d.roi, '買い方 ' + k + ' の回収率', 1e-12);
        near(ci.lo, d.lo, '買い方 ' + k + ' の幅の下', 1e-9);
        near(ci.hi, d.hi, '買い方 ' + k + ' の幅の上', 1e-9);
        assert.ok(ci.lo < ci.roi && ci.roi < ci.hi);
      });
    }
  );
});
t('labRoiCI: 買っていない（点数 0）なら null', () => {
  assert.strictEqual(lab.labRoiCI({ races: 0, pts: 0, pay: 0, pay2: 0, pts2: 0, paypts: 0 }, 100), null);
});

console.log('[月ごと]');
t('labMonthly: 期間の条件は無視して全部の月。場と判定では絞る', () => {
  const m = lab.labMonthly(data, { stadium: 1, from: '202503', types: ['ana', 'middle'] }, 1);
  assert.deepStrictEqual(
    m.map((x) => x.month),
    data.months
  );
  data.months.forEach((mon, i) => {
    const d = direct({ stadium: 1, from: mon, to: mon, types: ['ana', 'middle'] }, 1);
    assert.strictEqual(m[i].races, d.races);
    assert.strictEqual(m[i].pts, d.pts);
    assert.strictEqual(m[i].pay, d.pay);
  });
});

console.log('[ページとデータ]');
t('lab.html: assets/lab.js を読む・検索に載せない・アプリへ戻れる', () => {
  const html = fs.readFileSync(path.join(ROOT, 'lab.html'), 'utf8');
  assert.ok(/<script src="assets\/lab\.js" defer><\/script>/.test(html));
  assert.ok(/name="robots" content="noindex/.test(html));
  assert.ok(/href="\.\/"/.test(html));
  assert.ok(!/<script>[\s\S]*?<\/script>/.test(html), 'インラインの script は CSP で止まる');
});
t('index.html: 入口は設定の画面にだけある（下のナビには出さない）', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const links = html.match(/href="lab\.html"/g) || [];
  assert.strictEqual(links.length, 1, '入口は 1 つ');
  const start = html.indexOf('id="pageSettings"');
  const settings = html.slice(start, html.indexOf('<div class="footer-note">', start));
  assert.ok(settings.indexOf('href="lab.html"') > 0, '設定の画面の中');
  const nav = html.slice(html.indexOf('<nav class="nav"'), html.indexOf('</nav>'));
  assert.ok(nav.indexOf('lab.html') < 0, 'ナビには出さない');
});
t('lab.js: データは data/lab/bet_compare.json から読む', () => {
  const code = fs.readFileSync(path.join(ROOT, 'assets', 'lab.js'), 'utf8');
  assert.ok(code.indexOf("'data/lab/bet_compare.json'") >= 0);
});
const DATA_FILE = path.join(ROOT, 'data', 'lab', 'bet_compare.json');
if (fs.existsSync(DATA_FILE)) {
  t('data/lab/bet_compare.json: 版 2・マスの数が買い方の数と同じ・全体の集計が overall と同じ並び', () => {
    const d = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    assert.strictEqual(d.version, 2);
    const S = d.strategies.length;
    assert.ok(S > 10);
    d.rows.forEach((row) => {
      assert.ok(row[0] >= 0 && row[0] < d.stadiums.length);
      assert.ok(row[1] >= 0 && row[1] < d.months.length);
      assert.ok(row[2] >= 0 && row[2] < d.types.length);
      assert.strictEqual(row[3].length, S);
      row[3].forEach((c) => {
        assert.ok(c.length === 5 || c.length === 7);
        assert.ok(c[2] <= c[0] && c[0] <= c[1] + 0);
      });
    });
    assert.deepStrictEqual(
      d.overall.map((o) => o.id),
      d.strategies.map((s) => s.id)
    );
    const tot = lab.labAggregate(d, {});
    const races = tot.reduce((a, x) => Math.max(a, x.races), 0);
    assert.ok(races <= d.races && races > 0.5 * d.races, 'いちばん多く買った買い方のレース数');
  });
}

console.log('[最近の表の読み方]');
t('labVerdict: 当たりが少ない / 過去と同じ / 高い / 低い / 比べる過去が無い', () => {
  const ci = { roi: 0.95, lo: 0.95 - 1.96 * 0.02, hi: 0.95 + 1.96 * 0.02 }; // 標準誤差 0.02
  assert.strictEqual(lab.labVerdict({ hits: 29 }, ci, 0.5), 'few');
  assert.strictEqual(lab.labVerdict({ hits: 30 }, ci, 0.9), 'same'); // 差 0.05 = 2.5 倍
  assert.strictEqual(lab.labVerdict({ hits: 30 }, ci, 0.88), 'high'); // 3.5 倍
  assert.strictEqual(lab.labVerdict({ hits: 30 }, ci, 1.02), 'low');
  assert.strictEqual(lab.labVerdict({ hits: 30 }, ci, null), 'none');
});
const recSample = () => ({
  version: 1,
  from: '20261201',
  stake: STAKE,
  types: data.types,
  stadiums: data.stadiums,
  all: { strategies: [data.strategies[0]], races: 400, months: data.months, rows: data.rows.map((r) => [r[0], r[1], r[2], [r[3][0]]]) },
  pre: { strategies: [data.strategies[0], Object.assign({ odds: true }, data.strategies[1])], races: 0, months: [], rows: [] },
  days: [
    { d: '20261209', np: 144, n: 140, o: 0, os: 'error' },
    { d: '20261210', np: 0, n: 0, o: 0, skip: 'nodata' },
    { d: '20261221', np: 144, n: 141, o: 0, os: 'none' },
    { d: '20261222', np: 144, n: 143, o: 120, os: 'ok' },
  ],
  pending: [{ d: '20261223', why: 'results' }],
});
t('labRecentView: 数えた日だけで期間を決める（pre はオッズのあった日だけ）', () => {
  const a = lab.labRecentView(recSample(), 'all'),
    p = lab.labRecentView(recSample(), 'pre');
  assert.deepStrictEqual([a.from, a.to, a.races], ['20261209', '20261222', 400]);
  assert.deepStrictEqual([p.from, p.to, p.races], ['20261222', '20261222', 0]);
});
t('labDayRows: 新しい順。足せなかった理由・待っている理由・やり直せるかどうか', () => {
  const r = lab.labDayRows(recSample(), 14, '20261224');
  assert.deepStrictEqual(r.map((x) => x.d), ['20261223', '20261222', '20261221', '20261210', '20261209']);
  assert.ok(/まだ足せない/.test(r[0].races));
  assert.deepStrictEqual([r[1].races, r[1].odds], ['143 / 144 レース', '120 レース']);
  assert.strictEqual(r[2].odds, '控えが無い');
  const rec = recSample();
  rec.days[3].nc = 12;
  assert.strictEqual(lab.labDayRows(rec, 14, '20261224')[1].races, '143 / 144 レース（中止 12）');
  assert.ok(/数えない/.test(r[3].races));
  assert.strictEqual(r[4].odds, '読めなかった', '控えの消えた日は、やり直すと書かない');
  assert.strictEqual(lab.labDayRows(recSample(), 14, '20261222')[4].odds, '読めなかった（やり直す）');
  assert.strictEqual(lab.labDayRows(recSample(), 2, '20261224').length, 2);
});
t('labStaleText: 最後の日が 3 日以上前なら知らせる', () => {
  assert.strictEqual(lab.labStaleText(recSample(), '20261224'), '');
  assert.ok(/12\/22/.test(lab.labStaleText(recSample(), '20261225')));
  assert.ok(lab.labStaleText({ days: [] }, '20261225'));
});

console.log('[画面（作り物の DOM）]');
// lab.html の id を持つ要素だけの、小さな DOM。select の value は、選んだ値か、最初の option
function runPage(files) {
  const html = fs.readFileSync(path.join(ROOT, 'lab.html'), 'utf8');
  class El {
    constructor(tag) {
      Object.assign(this, { tagName: tag.toUpperCase(), kids: [], attrs: {}, on: {}, _t: '', _v: null, style: {} });
    }
    appendChild(c) {
      c.parentNode = this;
      this.kids.push(c);
      return c;
    }
    set textContent(v) {
      this.kids = [];
      this._t = String(v);
      if (this.tagName === 'SELECT') this._v = null;
    }
    get textContent() {
      return this._t + this.kids.map((k) => k.textContent).join(' ');
    }
    get value() {
      if (this.tagName !== 'SELECT') return this._v == null ? '' : this._v;
      const s = this.kids.find((k) => k.value === this._v) || this.kids.filter((k) => k.selected).pop() || this.kids[0];
      return s ? s.value : '';
    }
    set value(v) {
      this._v = String(v);
    }
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    }
    getAttribute(k) {
      return k in this.attrs ? this.attrs[k] : null;
    }
    addEventListener(k, f) {
      this.on[k] = f;
    }
    querySelector(q) {
      const m = /data-view="(\w+)"/.exec(q);
      return this.kids.find((k) => k.attrs['data-view'] === m[1]);
    }
    scrollIntoView() {}
  }
  const ids = {};
  for (const m of html.matchAll(/<(\w+)([^>]*?)\bid="(\w+)"([^>]*)>/g)) {
    ids[m[3]] = new El(m[1]);
    ids[m[3]].checked = /\bchecked\b/.test(m[2] + m[4]);
  }
  for (const m of html.matchAll(/<button type="button" data-view="(\w+)"/g)) {
    const b = new El('button');
    b.attrs['data-view'] = m[1];
    ids.views.appendChild(b);
  }
  const doc = {
    readyState: 'complete',
    getElementById: (id) => {
      if (!ids[id]) throw new Error('lab.html に無い id: ' + id);
      return ids[id];
    },
    createElement: (x) => new El(x),
    createElementNS: (_, x) => new El(x),
  };
  const code = fs.readFileSync(path.join(ROOT, 'assets', 'lab.js'), 'utf8');
  const fetchFn = (u) => {
    const j = files[u];
    return Promise.resolve(j ? { ok: true, json: () => Promise.resolve(j) } : { ok: false, status: 404 });
  };
  new Function('document', 'fetch', 'localStorage', 'module', code).call({}, doc, fetchFn, { getItem: () => null, setItem() {}, removeItem() {} }, undefined);
  const press = (v) => ids.views.on.click({ target: ids.views.querySelector('data-view="' + v + '"'), currentTarget: ids.views });
  return new Promise((r) => setTimeout(() => r({ ids, press }), 20));
}
const PAST = Object.assign({}, data, { races: 400, from: '20250101', to: '20250331', generated: 'x', note: '過去の注', overall: [], preclose: null });
PAST.strategies = [data.strategies[0], Object.assign({ odds: true }, data.strategies[1])];
const B = 'data/lab/bet_compare.json',
  R = 'data/lab/recent.json';
async function ta(name, fn) {
  try {
    await fn();
    console.log('  PASS:', name);
    pass++;
  } catch (e) {
    console.log('  FAIL:', name, '\n    ', e.stack);
    fail++;
  }
}
(async () => {
  await ta('最初は「最近」。期間・過去の回収率・足した日が出る。オッズを使う買い方は出さない', async () => {
    const { ids } = await runPage({ [B]: PAST, [R]: recSample() });
    assert.strictEqual(ids.status.textContent, '');
    assert.ok(/2026\/12\/09〜2026\/12\/22・400 レース/.test(ids.meta.textContent), ids.meta.textContent);
    assert.strictEqual(ids.tbody.kids.length, 1);
    assert.ok(/過去 \d\.\d{3}・差は偶然の範囲/.test(ids.tbody.textContent), ids.tbody.textContent);
    assert.ok(/ぶれます/.test(ids.viewNote.textContent));
    assert.strictEqual(ids.fSort.value, 'past');
    assert.strictEqual(ids.days.hidden, false);
    assert.strictEqual(ids.daysBody.kids.length, 5);
  });
  await ta('「最近・締切前オッズ」が 0 レースでも壊れない。「過去」に戻すと元の表', async () => {
    const { ids, press } = await runPage({ [B]: PAST, [R]: recSample() });
    press('pre');
    assert.strictEqual(ids.tbody.kids.length, 0);
    assert.ok(/まだありません/.test(ids.viewNote.textContent));
    press('past');
    assert.strictEqual(ids.tbody.kids.length, 2);
    assert.ok(/確定オッズで選択/.test(ids.tbody.textContent));
    assert.ok(!/偶然の範囲/.test(ids.tbody.textContent));
    assert.strictEqual(ids.fSort.value, 'roi');
    assert.strictEqual(ids.days.hidden, true);
    assert.strictEqual(ids.note.textContent, '過去の注');
    assert.strictEqual(ids.views.querySelector('data-view="past"').attrs['aria-pressed'], 'true');
  });
  await ta('「最近・締切前オッズ」: オッズを使う買い方には、過去（確定オッズ）の回収率を並べない', async () => {
    const rec = recSample();
    Object.assign(rec.pre, { races: 400, months: data.months, rows: data.rows });
    const { ids, press } = await runPage({ [B]: PAST, [R]: rec });
    press('pre');
    assert.strictEqual(ids.tbody.kids.length, 2);
    const names = ids.tbody.kids.map((tr) => tr.kids[0].textContent);
    assert.ok(/固定 3 点/.test(names[0]) && /過去 \d/.test(names[0]), names[0]);
    assert.ok(/締切 1〜5 分前のオッズで選択/.test(names[1]) && !/過去/.test(names[1]), names[1]);
  });
  await ta('最近のデータが読めない時は、知らせて過去の表を出す', async () => {
    const { ids } = await runPage({ [B]: PAST });
    assert.ok(/最近の表のデータを読めませんでした/.test(ids.viewWarn.textContent));
    assert.strictEqual(ids.viewWarn.hidden, false);
    assert.strictEqual(ids.tbody.kids.length, 2);
  });
  await ta('本物の 2 つのファイルで、3 つの表がどれも出る', async () => {
    const real = {};
    [B, R].forEach((f) => (real[f] = JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'))));
    const { ids, press } = await runPage(real);
    assert.strictEqual(ids.tbody.kids.length, real[R].all.strategies.length);
    press('pre');
    press('past');
    assert.strictEqual(ids.tbody.kids.length, real[B].strategies.length);
    assert.deepStrictEqual(real[R].pre.strategies.map((s) => s.id), real[B].strategies.map((s) => s.id), '買い方の並び');
    assert.deepStrictEqual(real[R].pre.strategies.map((s) => s.label), real[B].strategies.map((s) => s.label), '買い方の名前');
  });
  t('sw.js: 裏ページはネットワーク優先（アプリの版が変わらなくても新しいページになる）', () => {
    const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    const m = /if \(isOwnOrigin && \(path\.endsWith\('\/lab\.html'\) \|\| path\.endsWith\('\/assets\/lab\.js'\)\)\) \{\s*e\.respondWith\(netFirst/.exec(sw);
    assert.ok(m && m.index < sw.lastIndexOf('cacheFirstStatic(e.request)'));
  });
  console.log('\n=== Result: ' + pass + ' passed, ' + fail + ' failed ===');
  process.exit(fail ? 1 : 0);
})();
