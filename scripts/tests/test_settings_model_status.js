/**
 * 設定の「予測モデル状態」を、実際の動きに合わせる（2026-12-09）
 *
 *   利用者の画面: 「Platt 校正: identity (校正前) (未校正, n=0)」の下に「✓ 自動再校正条件を満たしています」。
 *   表示の条件は「確率の付いた履歴が 200 件以上」だが、校正 (_refitPlattCoeffs) は、結果の後に作った予想 (backfilled)・
 *   前の版の予想 (model_v)・集計なしの予想 (noform) を除いた件数で当てはめる（_extractPlattPairs）。結果の後の予想が多い
 *   端末では、条件を満たしていると出したまま、いつまでも当てはめない（n=0 のまま）。
 *   直した後: 件数は当てはめと同じ決まりで数え (_plattEligibleCount)、足りない間は「校正に使える履歴 N / 200 件」。
 *   当てはめたら、その場で行を書き直す。止めてある端末の学習 (L2_LR0 = 0)・z-score は「止めています」と書くか、出さない。
 *
 *   node scripts/tests/test_settings_model_status.js
 */
'use strict';

const assert = require('assert');
const { makeCtx } = require('./_vm_harness');

let pass = 0;
let fail = 0;
const tests = [];
function t(name, fn) {
  tests.push([name, fn]);
}

// id ごとに同じ物を返す DOM（loadSettings が書いた innerHTML を読むため）
function withDom(ctx) {
  const els = {};
  ctx.document.getElementById = (id) => {
    if (!els[id]) els[id] = { id, innerHTML: '', textContent: '', value: '', checked: false, style: {}, classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {}, setAttribute() {}, querySelectorAll: () => [] };
    return els[id];
  };
  return els;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 確率の付いた、結果のある履歴の 1 行
function row(ctx, i, extra) {
  const probs = [0.5, 0.2, 0.12, 0.09, 0.06, 0.03].map((p, k) => ({ boat: k + 1, prob: p }));
  const winner = (i % 6) + 1;
  const rest = [1, 2, 3, 4, 5, 6].filter((b) => b !== winner);
  return Object.assign(
    {
      date: '2026120' + ((i % 5) + 1),
      stadium: (i % 24) + 1,
      race: (i % 12) + 1,
      actual: [winner].concat(rest.slice(0, 2)),
      mark_probs: probs,
      raw_probs: probs,
      model_v: ctx.MODEL_VERSION,
      trifecta_bets: [],
    },
    extra || {}
  );
}

function setup(history) {
  const ctx = makeCtx();
  const els = withDom(ctx);
  ctx.localStorage.setItem('boatrace_history', JSON.stringify(history(ctx)));
  return { ctx, els };
}

t('件数: 結果の後の予想・前の版・集計なし・結果なし・壊れた行は数えない（当てはめと同じ決まり）', () => {
  const ctx = makeCtx();
  const h = [
    row(ctx, 0),
    row(ctx, 1),
    row(ctx, 2, { backfilled: true }),
    row(ctx, 3, { model_v: ctx.MODEL_VERSION - 1 }),
    row(ctx, 4, { noform: true }),
    row(ctx, 5, { actual: [] }),
    null,
  ];
  assert.strictEqual(ctx._plattEligibleCount(h), 2);
  assert.strictEqual(ctx._plattEligibleCount(null), 0);
});

t('件数: raw_probs の無い古い行は、今の校正が「無変換」の時だけ数える（当てはめと同じ）', () => {
  const ctx = makeCtx();
  const legacy = row(ctx, 0);
  delete legacy.raw_probs;
  ctx._plattCoeffs = { a: 1, b: 0, fittedAt: 0, n: 0 };
  ctx._plattCoeffsByStadium = {};
  assert.strictEqual(ctx._plattEligibleCount([legacy]), 1);
  ctx._plattCoeffs = { a: 0.8, b: -0.1, fittedAt: Date.now(), n: 500 };
  assert.strictEqual(ctx._plattEligibleCount([legacy]), 0);
});

t('当てはめの入力: 壊れた行 (null) があっても例外にならない', () => {
  const ctx = makeCtx();
  const h = [null];
  for (let i = 0; i < 210; i++) h.push(row(ctx, i));
  const pairs = ctx._extractPlattPairs(h, true);
  assert.ok(pairs.length > 0, '210 行から当てはめの組ができる');
});

t('件数が足りない: 確率付きが 250 件でも、使えるのが 130 件なら「✓」を出さず、当てはめも呼ばない', async () => {
  const { ctx, els } = setup((c) => {
    const h = [];
    for (let i = 0; i < 250; i++) h.push(row(c, i, i < 120 ? { backfilled: true } : {}));
    return h;
  });
  let called = 0;
  ctx._refitPlattCoeffs = () => {
    called++;
    return Promise.resolve(null);
  };
  ctx.loadSettings();
  await sleep(20);
  const html = els.dbInfo.innerHTML;
  assert.ok(html.includes('確率付 250件'), '確率付きの件数はそのまま');
  assert.ok(html.includes('校正に使える履歴 130 / 200 件'), html);
  assert.ok(html.includes('まだ当てはめていません'), html);
  assert.ok(!html.includes('✓'), '足りない間は「✓」を出さない');
  assert.ok(!html.includes('自動再校正条件を満たしています'), '前の文は出さない');
  assert.strictEqual(called, 0, '足りない間は当てはめない');
});

t('件数が足りる: 「✓ 校正に使える履歴 230 件」→ 当てはめて、その場で値を書き直す', async () => {
  const { ctx, els } = setup((c) => {
    const h = [];
    for (let i = 0; i < 230; i++) h.push(row(c, i));
    return h;
  });
  ctx._plattCoeffs = { a: 1, b: 0, fittedAt: 0, n: 0 };
  ctx.loadSettings();
  const first = els.dbInfo.innerHTML;
  assert.ok(first.includes('✓ 校正に使える履歴 230 件'), first);
  assert.ok(first.includes('まだ当てはめていません'), first);
  await sleep(20); // 当てはめの後の書き直しは、Promise の後で走る
  for (let i = 0; i < 100 && !(els.calibStatus && els.calibStatus.innerHTML); i++) await sleep(20);
  assert.ok(ctx._plattCoeffs.fittedAt > 0, '当てはめた');
  assert.ok(ctx._plattCoeffs.n > 0);
  const line = els.calibStatus.innerHTML;
  assert.ok(/確率の校正: a=\d\.\d\d b=-?\d\.\d\d（0日前に当てはめ・n=\d+）/.test(line), line);
  assert.ok(line.includes('✓ 校正に使える履歴 230 件'), line);
});

t('当てはめの間に履歴が変わっても、書き直す行は、その時の件数（開いた時の古い数で上書きしない）', async () => {
  const { ctx, els } = setup((c) => {
    const h = [];
    for (let i = 0; i < 230; i++) h.push(row(c, i));
    return h;
  });
  let finish;
  ctx._refitPlattCoeffs = () =>
    new Promise((res) => {
      finish = () => {
        ctx._plattCoeffs = { a: 0.9, b: -0.2, fittedAt: Date.now(), n: 999 };
        res(ctx._plattCoeffs);
      };
    });
  ctx.loadSettings();
  assert.ok(els.dbInfo.innerHTML.includes('✓ 校正に使える履歴 230 件'));
  // 当てはめの間に、重複行の整理などで履歴が 150 件になった
  const h2 = [];
  for (let i = 0; i < 150; i++) h2.push(row(ctx, i));
  ctx.localStorage.setItem('boatrace_history', JSON.stringify(h2));
  finish();
  await sleep(20);
  const line = els.calibStatus.innerHTML;
  assert.ok(line.includes('a=0.90 b=-0.20（0日前に当てはめ・n=999）'), line);
  assert.ok(line.includes('校正に使える履歴 150 / 200 件'), line);
  assert.ok(!line.includes('230'), line);
});

t('当てはめが失敗しても、設定の画面は描ける（失敗は握りつぶさずに記録）', async () => {
  const { ctx, els } = setup((c) => {
    const h = [];
    for (let i = 0; i < 220; i++) h.push(row(c, i));
    return h;
  });
  const warned = [];
  ctx.console = Object.assign({}, console, { warn: (...a) => warned.push(a.join(' ')), log: () => {} });
  ctx._refitPlattCoeffs = () => Promise.reject(new Error('boom'));
  ctx.loadSettings();
  await sleep(20);
  assert.ok(els.dbInfo.innerHTML.includes('✓ 校正に使える履歴 220 件'));
  assert.ok(warned.some((w) => w.includes('[Platt] refit failed')), warned.join('\n'));
});

t('当てはめた後は、7 日たつまで当てはめ直さない', async () => {
  const { ctx, els } = setup((c) => {
    const h = [];
    for (let i = 0; i < 230; i++) h.push(row(c, i));
    return h;
  });
  ctx._plattCoeffs = { a: 0.9, b: -0.1, fittedAt: Date.now() - 2 * 86400000, n: 1300 };
  let called = 0;
  ctx._refitPlattCoeffs = () => {
    called++;
    return Promise.resolve(null);
  };
  ctx.loadSettings();
  await sleep(20);
  assert.strictEqual(called, 0);
  assert.ok(els.dbInfo.innerHTML.includes('確率の校正: a=0.90 b=-0.10（2日前に当てはめ・n=1300）'), els.dbInfo.innerHTML);
});

t('止めてある端末の学習・z-score: 0 のままの数を出さず、止めていると書く', async () => {
  const { ctx, els } = setup(() => []);
  assert.strictEqual(ctx.L2_LR0, 0, '前提: 端末の学習は止めてある');
  assert.strictEqual(ctx.TUNING.PREDICTION.ENABLE_ZSCORE, false, '前提: z-score は使っていない');
  ctx.loadSettings();
  await sleep(10);
  const html = els.dbInfo.innerHTML;
  assert.ok(html.includes('端末の学習: 止めています'), html);
  assert.ok(!html.includes('L2 学習ステップ'), html);
  assert.ok(!html.includes('rolling stats'), html);
  assert.ok(html.includes('校正に使える履歴 0 / 200 件'), html);
});

t('壊れた行 (null) が履歴にあっても、設定の画面は描ける', async () => {
  const { ctx, els } = setup((c) => [null, row(c, 0)]);
  ctx.loadSettings();
  await sleep(10);
  assert.ok(els.dbInfo.innerHTML.includes('予想履歴: 2件'), els.dbInfo.innerHTML);
  assert.ok(els.dbInfo.innerHTML.includes('確率付 1件'), els.dbInfo.innerHTML);
});

(async () => {
  console.log('Settings: model status matches what the app actually does');
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log('  PASS:', name);
      pass++;
    } catch (e) {
      console.log('  FAIL:', name, '\n    ', e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n     ') : e);
      fail++;
    }
  }
  console.log(`\n=== Result: ${pass} passed, ${fail} failed ===`);
  process.exit(fail ? 1 : 0);
})();
