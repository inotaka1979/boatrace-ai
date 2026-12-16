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
// Public: _seriesPointsHtml / _spRefresh / _spToggle / _spLead

/* global escText, STADIUMS, ACTION_HANDLERS, currentStadium */
'use strict';

var SP_CLASSES = ['A1', 'A2', 'B1', 'B2'];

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

function _spRowHtml(r, left) {
  var rank = _spInt(r.rank);
  var n = _spInt(r.n);
  var pts = _spInt(r.pts);
  var rate = _spNum(r.rate);
  var acc = _spInt(r.acc);
  var cls = SP_CLASSES.indexOf(r.cls) >= 0 ? r.cls : '';
  var h = '<tr><td>' + (rank !== null ? rank : '−') + '</td>';
  h +=
    '<th class="racer-link" role="button" tabindex="0" data-action="openRacer" data-arg-id="' +
    r.no +
    '">' +
    (_spEsc(r.name) || String(r.no)) +
    (cls ? ' <span class="vt-sub">' + cls + '</span>' : '') +
    (acc ? ' <span class="vt-up">事故' + acc + '</span>' : '') +
    '</th>';
  h += '<td>' + (n !== null ? n : '−') + '</td><td>' + (pts !== null ? pts : '−') + '</td>';
  h += '<td><b>' + (rate !== null ? rate.toFixed(2) : '−') + '</b></td>';
  if (left) {
    var l = _spInt(r.left);
    h += '<td>' + (l ? l : '') + '</td>';
  }
  return h + '</tr>';
}

function _spTableHtml(st) {
  var rows = _spRows(st);
  var left =
    st.phase !== 'done' &&
    rows.some(function (r) {
      return _spInt(r.left) > 0;
    });
  var seats = _spInt(st.seats);
  var h =
    '<div class="vt-scroll"><table class="vt-t sp-t"><tr><th>順位</th><th>選手</th><th>走</th><th>得点</th><th>得点率</th>';
  if (left) h += '<th>今日残り</th>';
  h += '</tr>';
  var inSeat = function (r) {
    var k = r ? _spInt(r.rank) : null;
    return k !== null && k <= seats;
  };
  rows.forEach(function (r, i) {
    var row = _spRowHtml(r, left);
    // 準優の席の数の順位の下に線（同じ順位が席をまたぐ時は、その順位の最後の人の下）
    if (seats && inSeat(r) && !inSeat(rows[i + 1])) row = row.replace('<tr>', '<tr class="sp-cut">');
    h += row;
  });
  return h + '</table></div>';
}

function _spNoteHtml(st) {
  var seats = _spInt(st.seats);
  var races = _spInt(st.races);
  var s = '自前の計算です（着順点 1着10・2着8・3着6・4着4・5着2・6着1、事故は0点）。公式の得点率と違うことがあります。';
  if (seats) s += '線は準優の' + seats + '席の目安です。';
  if (races !== null) s += '数えたレース: ' + races + '。';
  return '<div class="vt-note">' + s + '</div>';
}

// 見出しの下に入れる HTML（データが無い場・未取得の間は ''。古ければ取りに行く）
function _seriesPointsHtml(sid) {
  if (typeof globalThis._loadSeriesPoints === 'function') globalThis._loadSeriesPoints(_spRefresh);
  var fn = globalThis._seriesPointsFor;
  var st = typeof fn === 'function' ? fn(sid) : null;
  if (!st || !_spRows(st).length) return '';
  var open = globalThis._spOpen === true;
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
    _spTableHtml(st) +
    _spNoteHtml(st) +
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
  if (typeof head === 'function') head(currentStadium);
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
