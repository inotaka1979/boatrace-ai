/**
 * オッズの券種を増やす（2026-12-15。利用者の依頼「3連単と2連単しかオッズが見れないので他のオッズも表示して」）
 *
 *   - 単勝・複勝（oddstf）、2連単・2連複（odds2tf）、3連単（odds3t）、3連複（odds3f）、拡連複（oddsk）を読む
 *     （assets/app.js の _oddsTableRows → _oddsPlaceFromRows / _oddsQuinellaFromRows / _oddsTrioFromRows）
 *   - 3連複・拡連複は、詳細画面で開いているレースだけ取る（_kickOffLiveOddsRefresh の full）
 *   - オッズのタブに券種の切り替え（_oddsKindList）。既定は 3連単。選んだ券種のオッズが無ければ、その旨を出す
 *   - 2連複・3連複のオッズは、裏ページの買い方（Q_ev12 / R_ev12。lab_picks.js）でも使える
 *
 *   公式ページの実物は、この開発環境から取れなかった（boatrace.jp への接続が許されていない）。
 *   下の表の作りは、2連単・3連単の読み方（同じ「番号の欄 + オッズの欄」の組）と、公開されている読み方に合わせて作った。
 *
 *   node scripts/tests/test_odds_kinds.js
 */
'use strict';

const assert = require('assert');
const { makeCtx } = require('./_vm_harness');

let pass = 0,
  fail = 0;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const QUIET = { log() {}, warn() {}, info() {}, error() {}, debug() {} };

function env() {
  const c = makeCtx();
  c.console = QUIET;
  c.programData = {};
  c.previewData = {};
  c.resultData = {};
  c.oddsData = { odds: [] };
  const els = {};
  c.document.getElementById = (id) =>
    els[id] || (els[id] = { id, innerHTML: '', style: {}, textContent: '', querySelector: () => null });
  c._els = els;
  return c;
}

// ---- 表の作り（td の並び）。{t: 文字, p: oddsPoint, f: is-fs14} ----
const cell = (t, p, f) => ({ t: String(t), p: !!p, f: !!f });
const blank = () => cell('', false, false);

// 2連複・拡連複: 行 = 大きい方の艇 b（2〜6）、列 = 小さい方の艇 a（1〜6）。各列 (番号, オッズ)。a >= b の列は空
function pairRows(val) {
  const rows = [];
  for (let b = 2; b <= 6; b++) {
    const cells = [];
    for (let a = 1; a <= 6; a++) {
      if (a < b) cells.push(cell(b), cell(val(a, b), true));
      else cells.push(blank(), blank());
    }
    rows.push(cells);
  }
  return rows;
}
// 3連複: グループ = 2番目の艇 b（2〜5）、各グループの行 = 3番目の艇 c（b+1〜6）。列 = 1番目の艇 a（1〜6）
//   先頭行は列ごとに (b [is-fs14], c, オッズ)、続く行は (c, オッズ)。a >= b の列は空
function trioRows(val, withFs) {
  const rows = [];
  for (let b = 2; b <= 5; b++) {
    for (let c = b + 1; c <= 6; c++) {
      const first = c === b + 1;
      const cells = [];
      for (let a = 1; a <= 6; a++) {
        const ok = a < b;
        if (first) cells.push(ok ? cell(b, false, withFs) : cell('', false, withFs));
        cells.push(ok ? cell(c) : blank(), ok ? cell(val(a, b, c), true) : blank());
      }
      rows.push(cells);
    }
  }
  return rows;
}
const qVal = (a, b) => (a * 10 + b) / 10; // 1-2 → 1.2
const wVal = (a, b) => `${a}.${b}-${b}.${a}`; // 1-2 → '1.2-2.1'
const tVal = (a, b, c) => a * 100 + b * 10 + c + 0.5; // 1-2-3 → 123.5

t('2連複: 15 通りを小さい順のキーで読む', () => {
  const c = env();
  const o = c._oddsQuinellaFromRows(pairRows(qVal), false);
  assert.strictEqual(Object.keys(o).length, 15);
  assert.strictEqual(o['1-2'], 1.2);
  assert.strictEqual(o['5-6'], 5.6);
  assert.strictEqual(o['2-1'], undefined);
});

t('2連複: 番号の欄が読めない時は、行の位置で大きい方の艇を決める', () => {
  const c = env();
  const rows = pairRows(qVal).map((r) => r.map((x) => (x.p ? x : cell(''))));
  const o = c._oddsQuinellaFromRows(rows, false);
  assert.strictEqual(Object.keys(o).length, 15);
  assert.strictEqual(o['3-4'], 3.4);
});

t('拡連複: [下限, 上限] で読む', () => {
  const c = env();
  const o = c._oddsQuinellaFromRows(pairRows(wVal), true);
  assert.strictEqual(Object.keys(o).length, 15);
  assert.deepStrictEqual(Array.from(o['1-2']), [1.2, 2.1]);
  assert.deepStrictEqual(Array.from(o['4-6']), [4.6, 6.4]);
});

t('3連複: 20 通りを読む（is-fs14 の印あり・なし）', () => {
  const c = env();
  for (const withFs of [true, false]) {
    const o = c._oddsTrioFromRows(trioRows(tVal, withFs));
    assert.strictEqual(Object.keys(o).length, 20, 'withFs=' + withFs);
    assert.strictEqual(o['1-2-3'], 123.5);
    assert.strictEqual(o['2-4-6'], 246.5);
    assert.strictEqual(o['4-5-6'], 456.5);
  }
});

t('3連複: 使わない列が無い（行の長さが列の数で変わる）表も、is-fs14 の印で先頭行を見分けて読む', () => {
  const c = env();
  const rows = trioRows(tVal, true).map((r) => {
    const stride = r[0].f ? 3 : 2;
    const out = [];
    for (let i = 0; i < r.length; i += stride) if (r[i + stride - 1].p) out.push(...r.slice(i, i + stride));
    return out;
  });
  assert.ok(rows.some((r) => r.length !== 18 && r.length !== 12), 'テストの前提: 長さの違う行がある');
  const o = c._oddsTrioFromRows(rows);
  assert.strictEqual(Object.keys(o).length, 20);
  assert.strictEqual(o['3-4-6'], 346.5);
});

t('3連複: 3連単の表（全部の列が埋まる）を渡しても、小さい順でない組は読まない', () => {
  const c = env();
  // 3連単の作り: 列 = 1着、2着は 1着以外、3着は残り
  const rows = [];
  for (let gi = 0; gi < 5; gi++) {
    for (let ti = 0; ti < 4; ti++) {
      const cells = [];
      for (let a = 1; a <= 6; a++) {
        const seconds = [1, 2, 3, 4, 5, 6].filter((x) => x !== a);
        const b = seconds[gi];
        const c3 = [1, 2, 3, 4, 5, 6].filter((x) => x !== a && x !== b)[ti];
        if (ti === 0) cells.push(cell(b, false, true));
        cells.push(cell(c3), cell('9.9', true));
      }
      rows.push(cells);
    }
  }
  const o = c._oddsTrioFromRows(rows);
  Object.keys(o).forEach((k) => {
    const [a, b, d] = k.split('-').map(Number);
    assert.ok(a < b && b < d, k);
  });
});

t('複勝: 艇ごとに [下限, 上限]。欠場などの文字は読まない', () => {
  const c = env();
  const rows = [1, 2, 3, 4, 5, 6].map((b) => [cell(b), cell('選手' + b), cell(b === 4 ? '欠場' : `1.${b}-2.${b}`, true)]);
  const o = c._oddsPlaceFromRows(rows);
  assert.deepStrictEqual(Array.from(o['1']), [1.1, 2.1]);
  assert.strictEqual(o['4'], undefined);
  assert.strictEqual(Object.keys(o).length, 5);
});

t('オッズの幅の読み方', () => {
  const c = env();
  assert.deepStrictEqual(Array.from(c._oddsRange('1.0-1.3')), [1, 1.3]);
  assert.deepStrictEqual(Array.from(c._oddsRange(' 12.5 - 15.0 ')), [12.5, 15]);
  assert.deepStrictEqual(Array.from(c._oddsRange('2.4')), [2.4, 2.4]);
  assert.strictEqual(c._oddsRange(''), null);
  assert.strictEqual(c._oddsRange('欠場'), null);
  assert.strictEqual(c._oddsRange('3.0-1.0'), null);
});

t('空の表・崩れた表は null（画面は「まだ取れていません」）', () => {
  const c = env();
  assert.strictEqual(c._oddsQuinellaFromRows([], false), null);
  assert.strictEqual(c._oddsTrioFromRows([]), null);
  assert.strictEqual(c._oddsPlaceFromRows([[cell('1')]]), null);
  assert.strictEqual(c._oddsQuinellaFromRows([[cell('2'), cell('3.4', true), cell('9')]], false), null);
});

// ---- DOM の読み方（td の並びを作る所）。tbody の行の、td だけを順に読む ----
function fakeTable(rows) {
  return {
    querySelectorAll: (sel) => {
      assert.strictEqual(sel, 'tbody tr');
      return rows.map((cells) => ({
        children: cells.map((x) => ({
          tagName: x.th ? 'TH' : 'TD',
          textContent: ' ' + x.t + '\n',
          classList: { contains: (k) => (k === 'oddsPoint' ? !!x.p : k === 'is-fs14' ? !!x.f : false) },
        })),
      }));
    },
  };
}
t('_oddsTableRows: td の文字と印を読む（th は飛ばす）', () => {
  const c = env();
  const rows = c._oddsTableRows(fakeTable([[{ t: 'x', th: true }, cell('2', false, true), cell('3.4', true)]]));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(rows)), [[{ t: '2', p: false, f: true }, { t: '3.4', p: true, f: false }]]);
  assert.deepStrictEqual(Array.from(c._oddsTableRows(null)), []);
});

t('ページの表から: 2連複は 2 つ目の表、拡連複・3連複は最後の表を読む', () => {
  const c = env();
  const exTable = fakeTable([]);
  const quTable = fakeTable(pairRows(qVal));
  const wideTable = fakeTable(pairRows(wVal));
  const trioTable = fakeTable(trioRows(tVal, true));
  let tables = [];
  c.DOMParser = class {
    parseFromString() {
      return { querySelectorAll: (sel) => (sel === 'div.table1 table' ? tables : []) };
    }
  };
  tables = [exTable, quTable];
  assert.strictEqual(c._parseQuinellaHtml('<html>')['2-3'], 2.3);
  tables = [quTable];
  assert.strictEqual(c._parseQuinellaHtml('<html>'), null, '表が 1 つ（2連単だけ）なら 2連複は無い');
  tables = [fakeTable([]), wideTable];
  assert.deepStrictEqual(Array.from(c._parseWideHtml('<html>')['1-3']), [1.3, 3.1]);
  tables = [fakeTable([]), trioTable];
  assert.strictEqual(c._parseTrioHtml('<html>')['1-2-3'], 123.5);
});

// ---- 取りに行く券種 ----
t('取得: 3連複・拡連複は full の時だけ Worker に頼む', async () => {
  const c = env();
  const urls = [];
  c.fetch = (u) => {
    urls.push(String(u));
    return Promise.resolve({ ok: true, text: () => Promise.resolve('<html></html>') });
  };
  c.DOMParser = class {
    parseFromString() {
      return { querySelector: () => null, querySelectorAll: () => [] };
    }
  };
  await c._fetchLiveOddsForRace(2, 12, false);
  assert.deepStrictEqual(urls.map((u) => new URL(u).searchParams.get('type')).sort(), ['exacta', 'trifecta', 'win']);
  urls.length = 0;
  await c._fetchLiveOddsForRace(2, 12, true);
  assert.deepStrictEqual(
    urls.map((u) => new URL(u).searchParams.get('type')).sort(),
    ['exacta', 'trifecta', 'trio', 'wide', 'win']
  );
});

t('取得: 開いているレースは full。一覧の先回りで取った直後に開いても、待たずに full で取り直す', async () => {
  const c = env();
  const calls = [];
  c._fetchLiveOddsForRace = (sid, rn, full) => {
    calls.push([sid, rn, !!full]);
    const o = { stadium: sid, race: rn, trifecta: { '1-2-3': 5 } };
    if (full) o.trio = { '1-2-3': 3.3 };
    return Promise.resolve(o);
  };
  const flush = () => new Promise((r) => setTimeout(r, 5));
  c.currentStadium = 2;
  c.currentRace = 1;
  c._kickOffLiveOddsRefresh(2, 5); // 一覧の先回り（開いていないレース）
  await flush();
  assert.deepStrictEqual(calls, [[2, 5, false]]);
  c.currentRace = 5; // そのレースを開く
  c._kickOffLiveOddsRefresh(2, 5);
  await flush();
  assert.deepStrictEqual(calls[1], [2, 5, true], '開いた時に full で取っていない');
  assert.strictEqual(c.getOddsForRace(2, 5).trio['1-2-3'], 3.3);
  c._kickOffLiveOddsRefresh(2, 5); // 30 秒以内の 2 回目は取らない
  await flush();
  assert.strictEqual(calls.length, 2);
  // 先回りでない取得が、後から 3連複を消さない
  c.currentRace = 1;
  c._liveOddsLastFetched['2-5'] = 0;
  c._kickOffLiveOddsRefresh(2, 5);
  await flush();
  assert.deepStrictEqual(calls[2], [2, 5, false]);
  assert.strictEqual(c.getOddsForRace(2, 5).trio['1-2-3'], 3.3);
});

t('取得: 先回りの取得中に開いたら、終わってから full で取り直す', async () => {
  const c = env();
  const calls = [];
  let release;
  c._fetchLiveOddsForRace = (sid, rn, full) => {
    calls.push(!!full);
    const o = { stadium: sid, race: rn, trifecta: { '1-2-3': 5 } };
    if (full) o.wide = { '1-2': [1.1, 1.4] };
    return calls.length === 1 ? new Promise((r) => (release = () => r(o))) : Promise.resolve(o);
  };
  const flush = () => new Promise((r) => setTimeout(r, 5));
  c.currentStadium = 3;
  c.currentRace = 9;
  c._kickOffLiveOddsRefresh(3, 4);
  c.currentRace = 4;
  c._kickOffLiveOddsRefresh(3, 4); // 取得中
  assert.deepStrictEqual(calls, [false]);
  release();
  await flush();
  await flush();
  assert.deepStrictEqual(calls, [false, true]);
  assert.deepStrictEqual(Array.from(c.getOddsForRace(3, 4).wide['1-2']), [1.1, 1.4]);
});

// ---- 画面 ----
function raceOdds() {
  const win = {},
    place = {},
    exacta = {},
    quinella = {},
    wide = {},
    trifecta = {},
    trio = {};
  for (let a = 1; a <= 6; a++) {
    win[a] = a + 0.5;
    place[a] = [1 + a / 10, 2 + a / 10];
    for (let b = 1; b <= 6; b++) {
      if (a === b) continue;
      exacta[`${a}-${b}`] = a * 10 + b;
      if (a < b) {
        quinella[`${a}-${b}`] = qVal(a, b);
        wide[`${a}-${b}`] = [a + b / 10, b + a / 10];
      }
      for (let d = 1; d <= 6; d++) {
        if (d === a || d === b) continue;
        trifecta[`${a}-${b}-${d}`] = 999.9;
        if (a < b && b < d) trio[`${a}-${b}-${d}`] = tVal(a, b, d);
      }
    }
  }
  return { stadium: 2, race: 12, win, place, exacta, quinella, wide, trifecta, trio };
}
const RACE = {
  boats: [1, 2, 3, 4, 5, 6].map((n) => ({ racer_boat_number: n, racer_name: '選手 ' + n + '号' })),
};

t('画面: 券種の切り替えが 6 つ。既定は 3連単で、これまでの 3連単の表を出す', () => {
  const c = env();
  const h = c.renderOddsSection(2, 12, raceOdds(), null, RACE);
  assert.strictEqual((h.match(/data-action="setOddsKind"/g) || []).length, 6);
  ['3連単', '3連複', '2連単', '2連複', '拡連複', '単勝・複勝'].forEach((k) => assert.ok(h.includes('>' + k + '</button>'), k));
  assert.ok(/class="odds-kind-btn active"[^>]*data-arg-kind="trifecta"/.test(h));
  assert.ok(h.includes('3連単オッズ') && h.includes('trifecta-macour'));
  assert.ok(!h.includes('2連単オッズ'));
  assert.ok(h.includes('data-action="refreshOdds"'), 'オッズ更新のボタンが消えた');
});

t('画面: 2連単を選ぶと、これまでの 2連単の表', () => {
  const c = env();
  c._oddsKind = 'exacta';
  const h = c.renderOddsSection(2, 12, raceOdds(), null, RACE);
  assert.ok(h.includes('2連単オッズ') && h.includes('exacta-matrix'));
  assert.ok(!h.includes('trifecta-macour'));
});

t('画面: 単勝・複勝（人気・複勝の幅・選手名）', () => {
  const c = env();
  c._oddsKind = 'win';
  const h = c.renderOddsSection(2, 12, raceOdds(), null, RACE);
  assert.ok(h.includes('単勝・複勝オッズ'));
  assert.ok(h.includes('1.5') && h.includes('1.1〜2.1') && h.includes('1.6〜2.6'));
  assert.ok(h.includes('選手'), '選手名が無い');
  assert.ok(/<td>1<\/td><td><span class="odds-low">1\.5/.test(h), '1 号艇の人気・単勝');
});

t('画面: 2連複・拡連複・3連複', () => {
  const c = env();
  c._oddsKind = 'quinella';
  let h = c.renderOddsSection(2, 12, raceOdds(), null, RACE);
  assert.ok(h.includes('2連複オッズ') && h.includes('>5.6<') && h.includes('>1.2<'));
  c._oddsKind = 'wide';
  h = c.renderOddsSection(2, 12, raceOdds(), null, RACE);
  assert.ok(h.includes('拡連複オッズ') && h.includes('〜2.1'));
  c._oddsKind = 'trio';
  h = c.renderOddsSection(2, 12, raceOdds(), null, RACE);
  assert.ok(h.includes('3連複オッズ'));
  assert.strictEqual((h.match(/odds-trio-cell/g) || []).length, 20);
  assert.ok(h.includes('>123.5<') && h.includes('>456.5<'));
});

t('画面: 選んだ券種のオッズが無い時は、その旨を出す（ほかの券種の表は出さない）', () => {
  const c = env();
  const ro = raceOdds();
  delete ro.trio;
  c._oddsKind = 'trio';
  const h = c.renderOddsSection(2, 12, ro, null, RACE);
  assert.ok(h.includes('3連複のオッズは、まだ取れていません'));
  assert.ok(!h.includes('trifecta-macour'));
});

t('画面: 選手名などの文字は escText を通す', () => {
  const c = env();
  c._oddsKind = 'win';
  const race = { boats: [{ racer_boat_number: 1, racer_name: '<img src=x> 太郎' }] };
  const h = c.renderOddsSection(2, 12, raceOdds(), null, race);
  assert.ok(!h.includes('<img src=x>'));
});

t('切り替えのボタン: 押すと選んだ券種で表を描き直す。知らない券種は無視', () => {
  const c = env();
  c.currentStadium = 2;
  c.currentRace = 12;
  c.oddsData = { odds: [raceOdds()] };
  assert.strictEqual(typeof c.ACTION_HANDLERS.setOddsKind, 'undefined', 'ボタンを出す前は登録しない（critical を増やさない）');
  c._oddsKindTabsHtml('trifecta');
  c.ACTION_HANDLERS.setOddsKind({ dataset: { argKind: 'quinella' } });
  assert.strictEqual(c._oddsKind, 'quinella');
  assert.ok(c._els.detailOdds.innerHTML.includes('2連複オッズ'));
  c._setOddsKind('nope');
  assert.strictEqual(c._oddsKind, 'quinella');
});

// ---- 裏ページの買い方でも使える ----
t('2連複・3連複のオッズがあれば、裏ページの「期待値1.2以上」(Q_ev12 / R_ev12) の組が出る', () => {
  const c = env();
  const dist = {};
  const ro = raceOdds();
  Object.keys(ro.trifecta).forEach((k) => (dist[k] = 1 / 120));
  const none = c.labPicks(dist, { trifecta: ro.trifecta });
  assert.ok(none.Q_ev12.noOdds && none.R_ev12.noOdds);
  const got = c.labPicks(dist, { quinella: { '1-2': 100 }, trio: { '4-5-6': 500 } });
  assert.deepStrictEqual(
    Array.from(got.Q_ev12.tickets, (x) => x.combo),
    ['1=2']
  );
  assert.deepStrictEqual(
    Array.from(got.R_ev12.tickets, (x) => x.combo),
    ['4=5=6']
  );
});

(async () => {
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log('  PASS:', name);
      pass++;
    } catch (e) {
      console.log('  FAIL:', name, '\n    ', e && e.message);
      fail++;
    }
  }
  console.log(`\n合計: ${pass} PASS / ${fail} FAIL`);
  process.exit(fail === 0 ? 0 : 1);
})();
