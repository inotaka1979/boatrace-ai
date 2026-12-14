/**
 * 裏ページ（lab.html）の集計（2026-12-15）
 *
 * assets/lab.js の labAggregate（条件で絞って足す）・labRoiCI（回収率と 95% の幅の目安）・labMonthly（月ごと）を、
 * 小さな作り物のデータで 1 レースずつ数えた答えと比べる。data/lab/bet_compare.json があれば形も確かめる。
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

console.log('\n=== Result: ' + pass + ' passed, ' + fail + ' failed ===');
process.exit(fail ? 1 : 0);
