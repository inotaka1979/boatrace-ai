// 2026-12-16: 今節の得点率（レース一覧の見出しの下、場の特徴の下）— rest-detail chunk
//
// 利用者の依頼「各場の得点率を調べることできる？」→「アプリに入れる」。
//
// 2026-12-16（3 つ目）: 利用者の決定「自前はやめる」。手元の結果から数えた得点率（事故の減点やドリーム戦・選抜戦の
//   点が入らない）は出さず、公式の得点率（Worker /api/pointrank。boatrace.jp の得点率一覧、一般戦はレース場のサイトの
//   得点率ランキング）だけを出す。取れない場は数を出さず、理由を一言出す。
//
//   - たたんだ状態: 1 行（1 位の選手と得点率、何時の時点か）。取れない時は理由
//   - 「くわしく」で開く: 順位・選手・走った数・得点・得点率
//   - 選手の名前を押すと、選手の詳細を開く（racer_fav.js の openRacer）
//   - 名前は公式の表の名前、無ければ今日の番組表の名前、それも無ければ登録番号
//   - 1 つの場で別々の開催の表が並ぶ時（大村の 12/16: グランプリとグランプリシリーズ。利用者の指摘「ごっちゃに
//     なっている」）は表ごとに分け、表の名前はその表の選手が今日走るレースとレースの名前（番組表）から付ける
//
// 呼ばれ方: race_name.js の _racesHead（rest）が、場の特徴の後ろに _seriesPointsHtml(sid) を足す。
//   見出しは場を開くたび・定期更新のたびに書き直されるので、開閉の状態は globalThis._spOpen に持つ。
//   データは外から来る JSON なので、数値は数値であることを確かめてから出し、文字列は escText を通す。
//
// 2026-12-20: 公式に断られて取れない時、Worker は前に取った表を stale を付けて返す（利用者の決定「3つとも」の 3 つ目）。
//   「前に取った表です（12/19 20:40）」と書いて出す。今日走る選手の半分も表に載っていない時は、節が替わったと見て出さない
//   （断られた理由を出す）。番組表がまだ無い時は確かめずに出す。
//
// Public: _seriesPointsHtml / _spRefresh / _spToggle / _spLead / _spRowsOf / _spGroups

/* global escText, STADIUMS, ACTION_HANDLERS, currentStadium, programData, todayStr */
'use strict';

var SP_OFF_REASONS = {
  blocked: '公式サイトに断られています',
  http_403: '公式サイトに断られました',
  http_429: '公式サイトが混み合っています',
  busy: '混み合っています',
  no_table: '公式サイトに得点率の表がありません',
  no_header: '公式サイトのページの形が想定と違いました',
  few_rows: '公式サイトのページの形が想定と違いました',
  network: '取得できませんでした',
  fetch_error: '取得できませんでした',
  // 一般戦は boatrace.jp に表が無く、レース場のサイトの得点率ランキングを読む（Worker の venue_*）
  venue_no_page: 'レース場のサイトに得点率のページが見つかっていません',
  venue_no_data: 'レース場のサイトにまだ得点率が出ていません（レースが終わると出ます）',
  venue_no_table: 'レース場のサイトに得点率の表がありません（予選が終わると出さない場もあります）',
  venue_no_header: 'レース場のサイトのページの形が想定と違いました',
  venue_few_rows: 'レース場のサイトのページの形が想定と違いました',
  venue_same_as_official: 'レース場のサイトの得点率ランキングは公式サイトの一覧で、そこに表がありません',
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

// 使える行だけ（登録番号が整数・得点率が数）
function _spRowsOf(off) {
  if (!off || off.ok !== true || !Array.isArray(off.rows)) return [];
  return off.rows.filter(function (r) {
    return r && typeof r === 'object' && _spInt(r.no) !== null && _spNum(r.rate) !== null;
  });
}

// 今日の番組表の名前（登録番号 → 名前）
function _spProgramNames(sid) {
  var names = {};
  var st = typeof programData !== 'undefined' && programData ? programData[String(sid)] : null;
  if (!st || typeof st !== 'object') return names;
  Object.keys(st).forEach(function (rno) {
    var boats = st[rno] && Array.isArray(st[rno].boats) ? st[rno].boats : [];
    boats.forEach(function (b) {
      if (b && b.racer_number && typeof b.racer_name === 'string' && b.racer_name) names[b.racer_number] = b.racer_name;
    });
  });
  return names;
}

function _spName(r, names) {
  if (typeof r.name === 'string' && r.name) return r.name;
  return names[r.no] || '';
}

// 理由の一言
function _spWhy(reason) {
  var why = SP_OFF_REASONS[reason];
  if (!why) why = /^venue_/.test(String(reason)) ? 'レース場のサイトから読めませんでした' : '取得できませんでした';
  return why;
}

// 何時の時点か（JST の HH:MM）
function _spHm(iso) {
  var t = Date.parse(iso);
  if (!isFinite(t)) return '';
  var d = new Date(t + 9 * 3600 * 1000);
  var p = function (n) {
    return (n < 10 ? '0' : '') + n;
  };
  return p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
}

// 前に取った表の時刻。今日でなければ日付も（M/D HH:MM）
function _spWhen(iso) {
  var t = Date.parse(iso);
  if (!isFinite(t)) return '';
  var d = new Date(t + 9 * 3600 * 1000);
  var ymd = d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
  var today = typeof todayStr === 'function' ? todayStr() : '';
  var hm = _spHm(iso);
  return String(ymd) === today ? hm : d.getUTCMonth() + 1 + '/' + d.getUTCDate() + ' ' + hm;
}

// 前に取った表が、今日の番組表の選手と合うか（今日走る選手の半分以上が表に載っている）。番組表が無ければ合うとする
function _spStaleFits(rows, names) {
  var known = Object.keys(names || {});
  if (!known.length || !rows.length) return true;
  var inTable = {};
  rows.forEach(function (r) {
    inTable[r.no] = true;
  });
  var hit = known.filter(function (no) {
    return inTable[no] === true;
  }).length;
  return hit * 2 >= known.length;
}

// 表ごとに分ける（Worker は表が 2 つ以上ある時だけ行に g を付ける。大村の 12/16: グランプリとグランプリシリーズ）
function _spGroups(rows) {
  var multi = rows.some(function (r) {
    return _spInt(r.g) !== null;
  });
  if (!multi) return [rows];
  var order = [];
  var by = {};
  rows.forEach(function (r) {
    var g = _spInt(r.g);
    var k = g === null ? 'x' : String(g);
    if (!by[k]) {
      by[k] = [];
      order.push(k);
    }
    by[k].push(r);
  });
  return order.map(function (k) {
    return by[k];
  });
}

// 表の名前: その表の選手が今日走るレース（番組表）と、そのレースの名前（予選・トライアル１ など）
//   例「11R・12R（トライアル１）」「1R〜10R（予選）」。番組表に無ければ「表 N」
// 表ごとの見出し。レースは「出る選手がいちばん多い表」に割り当てる（同数なら前の表）。
// 大村のグランプリ開催のように、同じ選手が両方の表に載る時も、見出しのレースが重ならない
function _spGroupLabel(sid, groups, i) {
  var st = typeof programData !== 'undefined' && programData ? programData[String(sid)] : null;
  var mine = groups.map(function (g) {
    var m = {};
    g.forEach(function (r) {
      m[r.no] = true;
    });
    return m;
  });
  var rnos = [];
  var subs = {};
  if (st && typeof st === 'object') {
    Object.keys(st).forEach(function (k) {
      var race = st[k];
      var boats = race && Array.isArray(race.boats) ? race.boats : [];
      var best = -1;
      var bestN = 0;
      mine.forEach(function (m, gi) {
        var c = boats.filter(function (b) {
          return b && m[b.racer_number];
        }).length;
        if (c > bestN) {
          bestN = c;
          best = gi;
        }
      });
      var hit = best === i;
      var rno = parseInt(k, 10);
      if (!hit || !(rno >= 1 && rno <= 12)) return;
      rnos.push(rno);
      var sub = typeof race.race_subtitle === 'string' ? race.race_subtitle.trim() : '';
      if (sub) subs[sub] = (subs[sub] || 0) + 1;
    });
  }
  if (!rnos.length) return '表 ' + (i + 1);
  rnos.sort(function (a, b) {
    return a - b;
  });
  var parts = [];
  for (var a = 0; a < rnos.length; ) {
    var b = a;
    while (b + 1 < rnos.length && rnos[b + 1] === rnos[b] + 1) b++;
    parts.push(b - a >= 2 ? rnos[a] + 'R〜' + rnos[b] + 'R' : rnos.slice(a, b + 1).join('R・') + 'R');
    a = b + 1;
  }
  var top = '';
  Object.keys(subs).forEach(function (k) {
    if (!top || subs[k] > subs[top]) top = k;
  });
  return _spEsc(parts.join('・') + (top ? '（' + top + '）' : ''));
}

function _spTop(rows, names) {
  var top = rows[0];
  var name = _spEsc(_spName(top, names || {})) || String(top.no);
  return _spInt(top.rank) === 1 ? '1位 ' + name + ' ' + top.rate.toFixed(2) : rows.length + '人';
}

// たたんだ時の 1 行（表が分かれている時は、表ごとの 1 位）
function _spLead(off, names, sid) {
  if (off && off.loading) return '取りに行っています';
  var rows = _spRowsOf(off);
  if (!rows.length) return '出せません（' + _spWhy(off && off.reason) + '）';
  var hm = off.stale ? _spWhen(off.fetched_at) : _spHm(off.fetched_at);
  var groups = _spGroups(rows);
  var s =
    groups.length === 1
      ? _spTop(rows, names)
      : groups
          .map(function (g, i) {
            return _spGroupLabel(sid, groups, i) + ' ' + _spTop(g, names);
          })
          .join('、');
  return s + (hm ? '（' + hm + ' 時点）' : '');
}

function _spRowHtml(r, names) {
  var rank = _spInt(r.rank);
  var n = _spInt(r.n);
  var pts = _spNum(r.pts);
  var h = '<tr><td>' + (rank !== null ? rank : '−') + '</td>';
  h +=
    '<th class="racer-link" role="button" tabindex="0" data-action="openRacer" data-arg-id="' +
    r.no +
    '">' +
    (_spEsc(_spName(r, names)) || String(r.no)) +
    '</th>';
  h += '<td>' + (n !== null ? n : '−') + '</td><td>' + (pts !== null ? pts : '−') + '</td>';
  h += '<td><b>' + r.rate.toFixed(2) + '</b></td>';
  return h + '</tr>';
}

function _spTableHtml(rows, names) {
  var h =
    '<div class="vt-scroll"><table class="vt-t sp-t"><tr><th>順位</th><th>選手</th><th>走</th><th>得点</th><th>得点率</th></tr>';
  rows.forEach(function (r) {
    h += _spRowHtml(r, names);
  });
  return h + '</table></div>';
}

// 表が分かれている時は、表ごとに名前を付けて並べる
function _spTablesHtml(sid, rows, names) {
  var groups = _spGroups(rows);
  if (groups.length === 1) return _spTableHtml(rows, names);
  return groups
    .map(function (g, i) {
      return '<div class="vt-note"><b>' + _spGroupLabel(sid, groups, i) + '</b></div>' + _spTableHtml(g, names);
    })
    .join('');
}

function _spNoteHtml(off, groups) {
  var s =
    (off.source === 'venue'
      ? (off.official_refused === 'fetch_error'
          ? '公式サイトにつながらなかったので、'
          : typeof off.official_refused === 'string'
            ? '公式サイトに断られたので、'
            : '') + 'レース場のサイトの得点率ランキング'
      : '公式サイトの得点率一覧') + 'の値です（事故の減点やドリーム戦・選抜戦の点が入っています）。';
  if (groups.length > 1) {
    s += '別々の開催の表なので、順位と得点率は表ごとです。';
    var seen = {};
    var both = groups.some(function (g, gi) {
      return g.some(function (r) {
        if (seen[r.no] !== undefined && seen[r.no] !== gi) return true;
        seen[r.no] = gi;
        return false;
      });
    });
    if (both) s += '同じ選手が両方の表に載っていることがあります（公式の表のとおり）。';
  }
  if (off.stale && typeof off.stale === 'object') {
    var when = _spWhen(off.fetched_at);
    s += '公式サイトから今は取れないので、前に取った表です' + (when ? '（' + when + ' 時点）' : '') + '。';
  } else if (typeof off.last_fail === 'string') s += '最新の取得に失敗したので、前に取った値です。';
  return '<div class="vt-note">' + s + '</div>';
}

// 見出しの下に入れる HTML（まだ何も無い時は ''。古ければ取りに行く）
function _seriesPointsHtml(sid) {
  if (typeof globalThis._loadSeriesOfficial === 'function') globalThis._loadSeriesOfficial(sid, _spRefresh);
  var of = globalThis._seriesOfficialFor;
  var off = typeof of === 'function' ? of(sid) : null;
  if (!off) return '';
  var names = _spProgramNames(sid);
  // 前に取った表が今日の選手と合わない（節が替わった）時は出さず、断られた理由を出す
  if (off.stale && typeof off.stale === 'object' && !_spStaleFits(_spRowsOf(off), names)) {
    off = { ok: false, reason: typeof off.stale.reason === 'string' ? off.stale.reason : 'fetch_error' };
  }
  var rows = _spRowsOf(off);
  var lead = '<span class="vt-lead"><span class="vt-tag">得点率</span>' + _spLead(off, names, sid) + '</span>';
  // 数が無い時（取得中・取れない）は開くものが無いので、1 行だけ
  if (!rows.length) return '<div class="vt"><div class="vt-head">' + lead + '</div></div>';
  var open = globalThis._spOpen === true;
  var name = (typeof STADIUMS !== 'undefined' && STADIUMS[parseInt(sid, 10)]) || '';
  return (
    '<div class="vt"><button type="button" class="vt-head" id="spHead" data-action="spToggle" aria-expanded="' +
    (open ? 'true' : 'false') +
    '" aria-controls="spBody">' +
    lead +
    '<span class="vt-more" id="spMore">' +
    (open ? '閉じる ▴' : 'くわしく ▾') +
    '</span></button><div class="vt-body" id="spBody" role="region" aria-label="' +
    name +
    'の得点率"' +
    (open ? '' : ' hidden') +
    '>' +
    _spTablesHtml(sid, rows, names) +
    _spNoteHtml(off, _spGroups(rows)) +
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
globalThis._spRowsOf = _spRowsOf;
globalThis._spGroups = _spGroups;
