/**
 * 注目レース（レース詳細の ⭐）の「結果が確定」の通知（assets/app.js の _maybeNotifyNewResults / _loadWatched）
 *
 * 実害（2026-12-01）: 利用者の報告「更新を押すたびに琵琶湖の12R確定通知が届く」。
 *   通知は、起動のたび（画面の上の「更新」= 読み込み直し のたび）に、確定している注目レースをすべて知らせていた。
 *   知らせたレースを覚えていなかった（最後に知らせた時刻を書くだけで、読んでいなかった）。
 *   注目レースの印も日付を見ていなかったので、前の日までに付けた印が、別の日の同じ場・同じ R にも効いていた。
 *
 * ここで固定すること:
 *   1. 同じレースを知らせるのは、1 日 1 回だけ（何度起動しても）。後から確定したレースは、その時に 1 回
 *   2. 注目レースの印は、付けた日のレースのもの（前の日の印は、通知にも ⭐ の表示にも使わない）
 *   3. 前の日の結果（朝、今日の分に切り替わる前）では知らせない
 *   4. 前の版が今日すでに知らせていた時は、版が替わった最初の起動でもう 1 度出さない
 *
 *   node scripts/tests/test_watched_notify.js
 */

'use strict';

const assert = require('assert');
const { makeCtx } = require('./_vm_harness');

let pass = 0,
  fail = 0;
function t(name, fn) {
  try {
    fn();
    pass++;
    console.log('  PASS: ' + name);
  } catch (e) {
    fail++;
    console.log('  FAIL: ' + name + '\n     ' + String(e && e.message ? e.message : e).split('\n')[0]);
  }
}
const J = (x) => JSON.parse(JSON.stringify(x));
const jst = (s) => Date.parse(s + '+09:00');
const HOUR = 3600000;
const DAY = '2026-12-01';
const NOW = jst(DAY + 'T21:50:00');
const TODAY = '20261201';
const BIWAKO = 11; // びわこ

const finished = (date) => ({ isFinished: true, race_date: date === undefined ? DAY : date, results: [1, 2, 3] });
const pending = () => ({ isFinished: false, race_date: DAY });
const star = (sid, race, ts) => ({ sid: String(sid), race: String(race), ts: ts === undefined ? NOW - 5 * HOUR : ts });

function mk(opt) {
  const o = opt || {};
  const ctx = makeCtx();
  const notes = [];
  function FakeNotification(title, init) {
    if (o.throws) throw new Error('Illegal constructor');
    notes.push({ title: title, body: init && init.body, tag: init && init.tag });
    this.close = function () {};
  }
  FakeNotification.permission = o.permission || 'granted';
  ctx.Notification = FakeNotification;
  const has = ctx.capabilities.has.bind(ctx.capabilities);
  ctx.capabilities.has = (k) => (k === 'notification' ? !o.unsupported : has(k));
  ctx.resultData = o.results === undefined ? { [BIWAKO]: { 12: finished() } } : o.results;
  const watched = o.watched === undefined ? [star(BIWAKO, 12)] : o.watched;
  if (watched !== null)
    ctx.localStorage.setItem('boatrace_watched', typeof watched === 'string' ? watched : JSON.stringify(watched));
  if (o.seen !== undefined)
    ctx.localStorage.setItem('boatrace_notify_seen', typeof o.seen === 'string' ? o.seen : JSON.stringify(o.seen));
  if (o.lastSeen !== undefined) ctx.localStorage.setItem('boatrace_notify_last_seen', String(o.lastSeen));
  const seen = () => {
    const raw = ctx.localStorage.getItem('boatrace_notify_seen');
    return raw == null ? null : JSON.parse(raw);
  };
  return { ctx, notes, seen };
}

console.log('[同じレースは 1 日 1 回だけ]');
t('何度起動しても（「更新」を何度押しても）、びわこ 12R の通知は 1 回だけ', () => {
  const { ctx, notes, seen } = mk();
  for (let i = 0; i < 5; i++) ctx._maybeNotifyNewResults(NOW + i * 60000);
  assert.deepStrictEqual(notes, [
    { title: '注目レースの結果が確定', body: 'びわこ 12R', tag: 'boatrace-watched-results' },
  ]);
  assert.deepStrictEqual(seen(), { d: TODAY, k: ['11-12'] });
});
t('後から確定した注目レースは、その時に 1 回（すでに知らせたレースは入れない）', () => {
  const { ctx, notes, seen } = mk({
    watched: [star(BIWAKO, 12), star(3, 10)],
    results: { [BIWAKO]: { 12: finished() }, 3: { 10: pending() } },
  });
  ctx._maybeNotifyNewResults(NOW);
  assert.deepStrictEqual(
    notes.map((n) => n.body),
    ['びわこ 12R']
  );
  ctx._maybeNotifyNewResults(NOW + 60000);
  assert.strictEqual(notes.length, 1, 'まだ確定していない');
  ctx.resultData[3][10] = finished();
  ctx._maybeNotifyNewResults(NOW + 120000);
  assert.deepStrictEqual(
    notes.map((n) => n.body),
    ['びわこ 12R', '江戸川 10R']
  );
  ctx._maybeNotifyNewResults(NOW + 180000);
  assert.strictEqual(notes.length, 2);
  assert.deepStrictEqual(seen(), { d: TODAY, k: ['11-12', '3-10'] });
});
t('同時に確定していた分は、1 つの通知にまとめる（3 件まで + 他 N 件）。2 回目は出さない', () => {
  const watched = [1, 2, 3, 4, 5].map((r) => star(BIWAKO, r));
  const results = { [BIWAKO]: Object.fromEntries([1, 2, 3, 4, 5].map((r) => [r, finished()])) };
  const { ctx, notes, seen } = mk({ watched, results });
  ctx._maybeNotifyNewResults(NOW);
  ctx._maybeNotifyNewResults(NOW + 1000);
  assert.deepStrictEqual(
    notes.map((n) => n.body),
    ['びわこ 1R / びわこ 2R / びわこ 3R 他2件']
  );
  assert.deepStrictEqual(seen().k, ['11-1', '11-2', '11-3', '11-4', '11-5']);
});
t('日付が変わったら、覚えを作り直す（次の日の同じ場・同じ R は、その日に 1 回）', () => {
  const next = jst('2026-12-02T16:40:00');
  const { ctx, notes, seen } = mk({
    watched: [star(BIWAKO, 12, next - HOUR)],
    results: { [BIWAKO]: { 12: finished('2026-12-02') } },
    seen: { d: TODAY, k: ['11-12'] },
  });
  ctx._maybeNotifyNewResults(next);
  ctx._maybeNotifyNewResults(next + 1000);
  assert.strictEqual(notes.length, 1);
  assert.deepStrictEqual(seen(), { d: '20261202', k: ['11-12'] });
});
t('知らせるレースが無くても、前の日の覚えは今日の分に置き換える', () => {
  const { ctx, notes, seen } = mk({
    results: { [BIWAKO]: { 12: pending() } },
    seen: { d: '20261130', k: ['11-12', '3-1'] },
  });
  ctx._maybeNotifyNewResults(NOW);
  assert.strictEqual(notes.length, 0);
  assert.deepStrictEqual(seen(), { d: TODAY, k: [] });
});

console.log('[注目レースの印は、付けた日のレースのもの]');
t('前の日に付けた印では知らせない（今日の同じ場・同じ R が確定しても）', () => {
  const { ctx, notes, seen } = mk({ watched: [star(BIWAKO, 12, jst('2026-11-30T15:00:00'))] });
  ctx._maybeNotifyNewResults(NOW);
  assert.strictEqual(notes.length, 0);
  assert.strictEqual(seen(), null, '印が無い時は、覚えも書かない');
});
t('日付の境目は JST: 今日の 0:30 に付けた印は今日のもの、昨日の 23:30 に付けた印は昨日のもの', () => {
  const a = mk({ watched: [star(BIWAKO, 12, jst(DAY + 'T00:30:00'))] });
  a.ctx._maybeNotifyNewResults(NOW);
  assert.strictEqual(a.notes.length, 1);
  const b = mk({ watched: [star(BIWAKO, 12, jst('2026-11-30T23:30:00'))] });
  b.ctx._maybeNotifyNewResults(NOW);
  assert.strictEqual(b.notes.length, 0);
});
t('_loadWatched: 今日の印だけを返す。ts の無い・数でない・壊れた行は使わない', () => {
  const rows = [
    star(BIWAKO, 12),
    star(3, 1, NOW - 30 * HOUR),
    { sid: '5', race: '2' },
    { sid: '6', race: '3', ts: 'x' },
    { sid: '7', race: '4', ts: -5 },
    null,
    'x',
    star(1, 6, NOW - 60000),
  ];
  const { ctx } = mk({ watched: rows });
  assert.deepStrictEqual(
    J(ctx._loadWatched(NOW)).map((w) => w.sid + '-' + w.race),
    ['11-12', '1-6']
  );
  const warn = console.warn;
  console.warn = () => {}; // safeParse が「読めなかった」と書く
  try {
    for (const bad of ['{"a":1}', '"x"', 'null', '5', 'not json']) {
      const c = mk({ watched: bad });
      assert.deepStrictEqual(J(c.ctx._loadWatched(NOW)), [], bad);
      c.ctx._maybeNotifyNewResults(NOW);
      assert.strictEqual(c.notes.length, 0, bad);
    }
  } finally {
    console.warn = warn;
  }
  assert.deepStrictEqual(J(mk({ watched: null }).ctx._loadWatched(NOW)), []);
});
t('⭐ の表示 (_isRaceWatched) も今日の印だけ。前の日の印のレースを押すと、今日の印が付き、古い印は消える', () => {
  const now = Date.now();
  const { ctx } = mk({
    watched: [star(BIWAKO, 12, now - 30 * HOUR), star(3, 5, now - 50 * HOUR), star(1, 2, now - 1000)],
  });
  assert.strictEqual(ctx._isRaceWatched(BIWAKO, 12), false, '前の日の印');
  assert.strictEqual(ctx._isRaceWatched(1, 2), true, '今日の印');
  ctx._toggleRaceWatched(BIWAKO, 12);
  assert.strictEqual(ctx._isRaceWatched(BIWAKO, 12), true);
  const saved = JSON.parse(ctx.localStorage.getItem('boatrace_watched'));
  assert.deepStrictEqual(
    saved.map((w) => w.sid + '-' + w.race),
    ['1-2', '11-12']
  );
  assert.ok(saved[1].ts >= now, '付けた時刻');
  ctx._toggleRaceWatched(BIWAKO, 12); // もう一度押すと外れる
  assert.strictEqual(ctx._isRaceWatched(BIWAKO, 12), false);
  assert.deepStrictEqual(
    JSON.parse(ctx.localStorage.getItem('boatrace_watched')).map((w) => w.sid + '-' + w.race),
    ['1-2']
  );
});
t('_watchDay: JST の日付。数でない・0 以下は 空', () => {
  const { ctx } = mk();
  assert.strictEqual(ctx._watchDay(jst('2026-12-01T00:00:00')), '20261201');
  assert.strictEqual(ctx._watchDay(jst('2026-12-01T23:59:59')), '20261201');
  assert.strictEqual(ctx._watchDay(jst('2026-12-01T00:00:00') - 1), '20261130');
  for (const bad of [0, -1, NaN, Infinity, null, undefined, '1764591234567', {}])
    assert.strictEqual(ctx._watchDay(bad), '', String(bad));
});

console.log('[前の日の結果では知らせない]');
t('結果の日付が今日でない時は、知らせない・覚えない（今日の結果が届いた時に知らせる）', () => {
  const { ctx, notes, seen } = mk({ results: { [BIWAKO]: { 12: finished('2026-11-30') } } });
  ctx._maybeNotifyNewResults(NOW);
  assert.strictEqual(notes.length, 0);
  assert.deepStrictEqual(seen(), { d: TODAY, k: [] });
  ctx.resultData[BIWAKO][12] = finished('20261201'); // ハイフンの無い形でも同じ日
  ctx._maybeNotifyNewResults(NOW + 1000);
  assert.strictEqual(notes.length, 1);
});
t('結果に日付が無い時は、今日の結果として扱う', () => {
  const { ctx, notes } = mk({ results: { [BIWAKO]: { 12: finished(null) } } });
  ctx._maybeNotifyNewResults(NOW);
  assert.strictEqual(notes.length, 1);
});

console.log('[版が替わった最初の起動]');
t(
  '前の版が今日すでに知らせていた時: いま確定している分は覚えるだけ（もう 1 度出さない）。その後に確定した分は知らせる',
  () => {
    const { ctx, notes, seen } = mk({
      watched: [star(BIWAKO, 12), star(3, 10)],
      results: { [BIWAKO]: { 12: finished() }, 3: { 10: pending() } },
      lastSeen: NOW - 10 * 60000,
    });
    ctx._maybeNotifyNewResults(NOW);
    assert.strictEqual(notes.length, 0);
    assert.deepStrictEqual(seen(), { d: TODAY, k: ['11-12'] });
    ctx.resultData[3][10] = finished();
    ctx._maybeNotifyNewResults(NOW + 60000);
    assert.deepStrictEqual(
      notes.map((n) => n.body),
      ['江戸川 10R']
    );
  }
);
t('前の版が今日知らせていて、いま確定している注目レースが無い時も、その後に確定した分は知らせる', () => {
  const { ctx, notes, seen } = mk({ results: { [BIWAKO]: { 12: pending() } }, lastSeen: NOW - 10 * 60000 });
  ctx._maybeNotifyNewResults(NOW);
  assert.strictEqual(notes.length, 0);
  assert.deepStrictEqual(seen(), { d: TODAY, k: [] });
  ctx.resultData[BIWAKO][12] = finished();
  ctx._maybeNotifyNewResults(NOW + 60000);
  assert.strictEqual(notes.length, 1);
});
t('前の版が最後に知らせたのが昨日まで・一度も無い・値が壊れている時は、ふつうに知らせる', () => {
  for (const last of [jst('2026-11-30T23:59:00'), undefined, 'abc', 0]) {
    const { ctx, notes } = mk({ lastSeen: last });
    ctx._maybeNotifyNewResults(NOW);
    assert.strictEqual(notes.length, 1, String(last));
  }
});
t('新しい版の覚えがある時は、前の版の値を見ない', () => {
  const { ctx, notes } = mk({ seen: { d: TODAY, k: [] }, lastSeen: NOW - 60000 });
  ctx._maybeNotifyNewResults(NOW);
  assert.strictEqual(notes.length, 1);
});

console.log('[何もしない時・壊れた値]');
t('通知の許可が無い・通知に対応していない・結果が無い・注目レースが無い時は、知らせず、覚えも書かない', () => {
  for (const o of [
    { permission: 'default' },
    { permission: 'denied' },
    { unsupported: true },
    { results: null },
    { results: {} },
    { watched: [] },
    { watched: null },
  ]) {
    const { ctx, notes, seen } = mk(o);
    ctx._maybeNotifyNewResults(NOW);
    assert.strictEqual(notes.length, 0, JSON.stringify(o));
    if (!('results' in o) || o.results === null) assert.strictEqual(seen(), null, JSON.stringify(o));
  }
});
t('覚えの値が壊れていても動く（知らせて、正しい形で書き直す）', () => {
  const warn = console.warn;
  console.warn = () => {}; // safeParse が「読めなかった」と書く
  try {
    for (const bad of ['"x"', '{"d":"20261201","k":"x"}', '{"d":20261201}', '[]', 'not json', '5']) {
      const { ctx, notes, seen } = mk({ seen: bad });
      ctx._maybeNotifyNewResults(NOW);
      ctx._maybeNotifyNewResults(NOW + 1000);
      assert.strictEqual(notes.length, 1, bad);
      assert.deepStrictEqual(seen(), { d: TODAY, k: ['11-12'] }, bad);
    }
  } finally {
    console.warn = warn;
  }
});
t('通知を出せなかった時（端末が断った）も例外にしない。同じレースを何度も試さない', () => {
  const { ctx, notes, seen } = mk({ throws: true });
  const warn = console.warn;
  console.warn = () => {};
  try {
    ctx._maybeNotifyNewResults(NOW);
    ctx._maybeNotifyNewResults(NOW + 1000);
  } finally {
    console.warn = warn;
  }
  assert.strictEqual(notes.length, 0);
  assert.deepStrictEqual(seen(), { d: TODAY, k: ['11-12'] });
});
t('時刻を渡さない時は、今の時刻で動く', () => {
  const now = Date.now();
  const d = new Date(now + 9 * HOUR).toISOString().slice(0, 10);
  const { ctx, notes } = mk({ watched: [star(BIWAKO, 12, now - 1000)], results: { [BIWAKO]: { 12: finished(d) } } });
  ctx._maybeNotifyNewResults();
  ctx._maybeNotifyNewResults();
  assert.strictEqual(notes.length, 1);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
