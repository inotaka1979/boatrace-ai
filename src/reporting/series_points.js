// 2026-12-16: 今節の得点率（目安。レース一覧の見出しの下、場の特徴の下）— rest-detail chunk
//
// 利用者の依頼「各場の得点率を調べることできる？」→「アプリに入れる」。公式の得点率の一覧は読まず、
//   取ってある番組表と結果から数えた値（scripts/build_points.py → data/racedata/points.json）を出す。
//   着順点 1 着 10〜6 着 1・事故は 0 点で数えるので、公式の数字（事故の減点・ドリーム戦の加点など）とずれうる。
//   画面には「目安」と、数え方を書く。
//
//   - たたんだ状態: 1 行（予選の何日目までか・今日が予選の最後か・1 位の選手と得点率）
//   - 「くわしく」で開く: 順位・選手（級・事故の数）・走った数・得点・得点率・今日の残り。準優の席の数が分かれば、
//     その順位の下に線を引く（席は準優のレース数 × 6 の目安。実際の選び方は場や開催で違う）
//   - 選手の名前を押すと、選手の詳細を開く（racer_fav.js の openRacer）
//
// 呼ばれ方: race_name.js の _racesHead（rest）が、場の特徴の後ろに _seriesPointsHtml(sid) を足す。
//   見出しは場を開くたび・定期更新のたびに書き直されるので、開閉の状態は globalThis._spOpen に持つ。
//   データは外から来る JSON なので、数値は数値であることを確かめてから出し、文字列は escText を通す。
//
// 2026-12-16（2 つ目）: 利用者の指摘「それだと減点等がわからない」。
//   - 事故は数ではなく印（F・L・妨・失・転…）で出す（points.json の accs）。自前の計算では 0 点のまま（減点の点数は
//     節ごとに違い、手元のデータに無い）。
//   - 欄を開いた時、公式の得点率（Worker /api/pointrank）を取り、「公式」の列に並べる。自前と違う選手は差を出す
//     （減点・選抜戦の着順点などの差）。公式のページの読み方は実物を見ずに書いたので、自前の計算と大きく食い違う時は
//     使わず（_spOfficialCheck）、取れなかった・使わなかった理由を表の下に出す。
//
// Public: _seriesPointsHtml / _spRefresh / _spToggle / _spLead / _spOfficialCheck

/* global escText, STADIUMS, ACTION_HANDLERS, currentStadium */
'use strict';

var SP_CLASSES = ['A1', 'A2', 'B1', 'B2'];
var SP_ACC_CODES = ['F', 'L', '転', '落', '沈', 'エ', '妨', '不', '失', '他'];
// 公式の値を使う条件: 自前の表の選手（1 走以上）の 7 割以上が公式の表にいて、そのうち 6 割以上は得点率の差が 1.0 以内
var SP_OFF_MATCH_MIN = 0.7;
var SP_OFF_CLOSE_MIN = 0.6;
var SP_OFF_CLOSE_DIFF = 1.0;
var SP_OFF_REASONS = {
  blocked: '公式サイトに断られています',
  http_403: '公式サイトに断られました',
  http_429: '公式サイトが混み合っています',
  busy: '混み合っています',
  no_table: '公式のページに得点率の表が見つかりませんでした',
  no_header: '公式のページの形が想定と違いました',
  few_rows: '公式のページの形が想定と違いました',
  mismatch: '自前の計算と大きく違ったので使っていません',
  network: '取得できませんでした',
  fetch_error: '取得できませんでした',
  // 一般戦は boatrace.jp に表が無く、レース場のサイトの得点率ランキングを読む（Worker の venue_*）
  venue_no_page: 'レース場のサイトの得点率のページの場所が分かっていません',
  venue_no_table: 'レース場のサイトに得点率の表が見つかりませんでした',
  venue_no_header: 'レース場のサイトのページの形が想定と違いました',
  venue_few_rows: 'レース場のサイトのページの形が想定と違いました',
};

function _spNum(x) {
  return typeof x === 'number' && Number.isFinite(x) ? x : null;
}

function _spInt(x) {
  var n = _spNum(x);
  return n !== null && n >= 0 && Math.floor(n) === n ? n : null;
}

function _spEsc(s) {
  return typeof s === 'string' ? escText(s) : '';
}

// 使える行だけ（登録番号が整数・得点率が数か null）
function _spRows(st) {
  return st.racers.filter(function (r) {
    return r && typeof r === 'object' && _spInt(r.no) !== null && (r.rate === null || _spNum(r.rate) !== null);
  });
}

function _spDays(st) {
  return Array.isArray(st.days)
    ? st.days.filter(function (d) {
        return typeof d === 'string';
      }).length
    : 0;
}

// たたんだ時の 1 行
function _spLead(st) {
  var rows = _spRows(st);
  var days = _spDays(st);
  var parts = [];
  if (st.phase === 'done') parts.push('予選' + days + '日間の最終');
  else if (days) parts.push('予選' + days + '日目まで' + (st.last === true ? '（今日が予選の最終日）' : ''));
  var top = rows[0];
  if (top && _spNum(top.rate) !== null && _spInt(top.rank) === 1)
    parts.push('1位 ' + _spEsc(top.name) + ' ' + top.rate.toFixed(2));
  else if (
    !rows.some(function (r) {
      return _spInt(r.n) > 0;
    })
  )
    parts.push('まだ確定したレースがありません');
  return parts.join('・');
}

// 事故の印（F・妨・失…）。決まった印だけを出す（外から来る文字は出さない）。印が無い古いファイルは「事故N」
function _spAccHtml(r) {
  var codes = Array.isArray(r.accs)
    ? r.accs.filter(function (c) {
        return SP_ACC_CODES.indexOf(c) >= 0;
      })
    : [];
  if (codes.length) return ' <span class="vt-up">' + codes.join('・') + '</span>';
  var acc = _spInt(r.acc);
  return acc ? ' <span class="vt-up">事故' + acc + '</span>' : '';
}

// ドリーム戦・選抜戦に出た印（"ド1" = ドリーム戦 1 着、"選F" = 選抜戦で F）。決まった形だけ出す
var SP_SP_RE = /^[ド選]([1-6]|[FL転落沈エ妨不失他])$/;
function _spSpHtml(r) {
  var sps = Array.isArray(r.sps)
    ? r.sps.filter(function (c) {
        return typeof c === 'string' && SP_SP_RE.test(c);
      })
    : [];
  return sps.length ? ' <span class="vt-sub">' + sps.join('・') + '</span>' : '';
}

// 公式の値を使えるか。使える時は { ok: true, map: 登録番号 → 公式の行, n: 人数 }
function _spOfficialCheck(st, off) {
  if (!off || typeof off !== 'object' || off.loading) return null;
  if (off.ok !== true || !Array.isArray(off.rows)) {
    return { ok: false, reason: typeof off.reason === 'string' ? off.reason : 'error' };
  }
  var map = {};
  off.rows.forEach(function (o) {
    if (o && _spInt(o.no) !== null && _spNum(o.rate) !== null) map[o.no] = o;
  });
  var mine = _spRows(st).filter(function (r) {
    return _spInt(r.n) > 0;
  });
  var matched = mine.filter(function (r) {
    return map[r.no];
  });
  var close = matched.filter(function (r) {
    var rate = _spNum(r.rate);
    return rate !== null && Math.abs(map[r.no].rate - rate) <= SP_OFF_CLOSE_DIFF;
  });
  if (
    !mine.length ||
    matched.length < mine.length * SP_OFF_MATCH_MIN ||
    close.length < matched.length * SP_OFF_CLOSE_MIN
  ) {
    return { ok: false, reason: 'mismatch' };
  }
  return { ok: true, map: map, n: matched.length };
}

// 公式の列: 公式の得点率と、自前との差（減点などで公式が低い = 赤・高い = 青）
function _spOffCell(r, map) {
  var o = map[r.no];
  if (!o) return '<td>−</td>';
  var rate = _spNum(r.rate);
  var d = rate !== null ? Math.round((o.rate - rate) * 100) / 100 : 0;
  var diff = '';
  if (d <= -0.01) diff = ' <span class="vt-up">' + '−' + (-d).toFixed(2) + '</span>';
  else if (d >= 0.01) diff = ' <span class="vt-dn">+' + d.toFixed(2) + '</span>';
  return '<td>' + o.rate.toFixed(2) + diff + '</td>';
}

function _spRowHtml(r, left, offMap) {
  var rank = _spInt(r.rank);
  var n = _spInt(r.n);
  var pts = _spInt(r.pts);
  var rate = _spNum(r.rate);
  var cls = SP_CLASSES.indexOf(r.cls) >= 0 ? r.cls : '';
  var h = '<tr><td>' + (rank !== null ? rank : '−') + '</td>';
  h +=
    '<th class="racer-link" role="button" tabindex="0" data-action="openRacer" data-arg-id="' +
    r.no +
    '">' +
    (_spEsc(r.name) || String(r.no)) +
    (cls ? ' <span class="vt-sub">' + cls + '</span>' : '') +
    _spAccHtml(r) +
    _spSpHtml(r) +
    '</th>';
  h += '<td>' + (n !== null ? n : '−') + '</td><td>' + (pts !== null ? pts : '−') + '</td>';
  h += '<td><b>' + (rate !== null ? rate.toFixed(2) : '−') + '</b></td>';
  if (offMap) h += _spOffCell(r, offMap);
  if (left) {
    var l = _spInt(r.left);
    h += '<td>' + (l ? l : '') + '</td>';
  }
  return h + '</tr>';
}

function _spTableHtml(st, offMap) {
  var rows = _spRows(st);
  var left =
    st.phase !== 'done' &&
    rows.some(function (r) {
      return _spInt(r.left) > 0;
    });
  var seats = _spInt(st.seats);
  var h =
    '<div class="vt-scroll"><table class="vt-t sp-t"><tr><th>順位</th><th>選手</th><th>走</th><th>得点</th><th>得点率</th>';
  if (offMap) h += '<th>公式</th>';
  if (left) h += '<th>今日残り</th>';
  h += '</tr>';
  var inSeat = function (r) {
    var k = r ? _spInt(r.rank) : null;
    return k !== null && k <= seats;
  };
  rows.forEach(function (r, i) {
    var row = _spRowHtml(r, left, offMap);
    // 準優の席の数の順位の下に線（同じ順位が席をまたぐ時は、その順位の最後の人の下）
    if (seats && inSeat(r) && !inSeat(rows[i + 1])) row = row.replace('<tr>', '<tr class="sp-cut">');
    h += row;
  });
  return h + '</table></div>';
}

// 公式の時刻（JST の HH:MM）
function _spHm(iso) {
  var t = Date.parse(iso);
  if (!isFinite(t)) return '';
  var d = new Date(t + 9 * 3600 * 1000);
  var p = function (n) {
    return (n < 10 ? '0' : '') + n;
  };
  return p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
}

function _spOffNote(off, chk) {
  if (off && off.loading) return '公式の得点率を取りに行っています。';
  if (!chk) return '';
  if (chk.ok) {
    var hm = _spHm(off.fetched_at);
    return (
      (off.source === 'venue'
        ? '「公式」はレース場のサイトの得点率ランキングです'
        : '「公式」は公式サイトの得点率です') +
      (hm ? '（' + hm + ' 時点）' : '') +
      '。自前と違う選手は、事故の減点やドリーム戦・選抜戦の点の違いなどです（赤 = 公式が低い）。'
    );
  }
  var why = SP_OFF_REASONS[chk.reason];
  if (!why) why = /^venue_/.test(chk.reason) ? 'レース場のサイトから読めませんでした' : '取得できませんでした';
  return '公式の得点率は出せていません（' + why + '）。';
}

function _spNoteHtml(st, off, chk) {
  var seats = _spInt(st.seats);
  var races = _spInt(st.races);
  var s =
    '自前の計算は、着順点 1着10・2着8・3着6・4着4・5着2・6着1、事故は0点です。事故の減点（節ごとに違う）は引いていません（赤い印が事故）。';
  var sp = Array.isArray(st.specials) ? st.specials.length : 0;
  if (sp) s += 'ドリーム戦・選抜戦（印 ド・選）も通常の点で数えています。';
  if (seats) s += '線は準優の' + seats + '席の目安です。';
  if (races !== null) s += '数えたレース: ' + races + '。';
  s += _spOffNote(off, chk);
  return '<div class="vt-note">' + s + '</div>';
}

// 見出しの下に入れる HTML（データが無い場・未取得の間は ''。古ければ取りに行く）
function _seriesPointsHtml(sid) {
  if (typeof globalThis._loadSeriesPoints === 'function') globalThis._loadSeriesPoints(_spRefresh);
  var fn = globalThis._seriesPointsFor;
  var st = typeof fn === 'function' ? fn(sid) : null;
  if (!st || !_spRows(st).length) return '';
  var open = globalThis._spOpen === true;
  // 公式の得点率は、欄を開いている時だけ取りに行く（Worker の負担を小さく）
  var off = null;
  if (open) {
    if (typeof globalThis._loadSeriesOfficial === 'function') globalThis._loadSeriesOfficial(sid, _spRefresh);
    var of = globalThis._seriesOfficialFor;
    off = typeof of === 'function' ? of(sid) : null;
  }
  var chk = _spOfficialCheck(st, off);
  var name = (typeof STADIUMS !== 'undefined' && STADIUMS[parseInt(sid, 10)]) || '';
  return (
    '<div class="vt"><button type="button" class="vt-head" id="spHead" data-action="spToggle" aria-expanded="' +
    (open ? 'true' : 'false') +
    '" aria-controls="spBody"><span class="vt-lead"><span class="vt-tag">得点率</span>' +
    _spLead(st) +
    '</span><span class="vt-more" id="spMore">' +
    (open ? '閉じる ▴' : 'くわしく ▾') +
    '</span></button><div class="vt-body" id="spBody" role="region" aria-label="' +
    name +
    'の得点率"' +
    (open ? '' : ' hidden') +
    '>' +
    _spTableHtml(st, chk && chk.ok ? chk.map : null) +
    _spNoteHtml(st, off, chk) +
    '</div></div>'
  );
}

// データが届いた時: レース一覧を開いていれば、見出しを書き直す
function _spRefresh() {
  if (typeof document === 'undefined') return;
  var page = document.getElementById('pageRaces');
  if (!page || !page.classList || !page.classList.contains('active')) return;
  if (typeof currentStadium === 'undefined' || currentStadium == null) return;
  var head = globalThis._racesHead;
  if (typeof head !== 'function') return;
  // 開く / たたむボタンにいた時は、書き直した後もそこに戻す（キーボード・読み上げで迷わないように）
  var had = document.activeElement && document.activeElement.id === 'spHead';
  head(currentStadium);
  if (had) {
    var btn = document.getElementById('spHead');
    if (btn && typeof btn.focus === 'function') btn.focus();
  }
}

// 開く / たたむ（見出しを書き直さず、その場で切り替える）
function _spToggle() {
  var open = globalThis._spOpen !== true;
  globalThis._spOpen = open;
  if (typeof document === 'undefined') return;
  var body = document.getElementById('spBody');
  var btn = document.getElementById('spHead');
  var more = document.getElementById('spMore');
  if (body) body.hidden = !open;
  if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (more) more.textContent = open ? '閉じる ▴' : 'くわしく ▾';
  // 開いた時は公式の得点率を取りに行き、届いたら書き直す（取得中の表示もそのため書き直す）
  if (open && typeof currentStadium !== 'undefined' && currentStadium != null) _spRefresh();
}

// data-action のハンドラ（critical の ACTION_HANDLERS に後から足す）
if (typeof ACTION_HANDLERS === 'object' && ACTION_HANDLERS) {
  ACTION_HANDLERS.spToggle = function () {
    _spToggle();
  };
}

globalThis._seriesPointsHtml = _seriesPointsHtml;
globalThis._spRefresh = _spRefresh;
globalThis._spToggle = _spToggle;
globalThis._spLead = _spLead;
globalThis._spOfficialCheck = _spOfficialCheck;
