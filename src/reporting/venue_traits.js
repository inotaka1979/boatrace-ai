// 2026-11-29: 場の特徴（レース一覧の見出しの下）— rest-detail chunk
//
// 利用者の依頼「各場の特徴の詳細を調べれますか？インが強いとかどんな風が吹くとアウトが強くなるとか」。
//   過去 3 年の全レースの集計（scripts/build_venue_traits.py → data/db/venue_traits.json。月に 1 回作り直す）を、
//   場のレース一覧の見出し（#racesTitle）の下に出す。
//
//   - たたんだ状態: 1〜2 行（インの強さ・1 コース 1 着率と順位・風の吹きやすさ）
//   - 「くわしく」で開く: コース別（1 着率・2 連対率・3 連対率）/ 決まり手 / 1 コースが負けた時 / 季節 / 万舟率・枠なり率 /
//     風（吹きやすさ・向き・風ごとの 1 コース 1 着率・全国の傾向）/ 水面
//   - 1 コースが負けた時（2026-12-04。利用者の依頼「朝調べた情報も場ごとにして場の特徴に追加して」）: 勝つコース /
//     1 コースの艇の 2 着・3 着 / 多い勝ち方とその時の 2 着 / 多い 3 連単（コースの並び）/ 3 連単の配当の中央値。
//     集計の lose1 欄（月に 1 回の作り直しで入る。無いデータの時は、この欄を出さない）
//
// 風の数字は「レース番号と季節の違いをそろえ、全国の傾向へ寄せた推定」。場ごとの素の集計は標本が少なく、
//   検証期間では全国共通の値より当たらなかった（docs/history/2026-11-5.md の「場の特徴」の節）。
//
// 呼ばれ方: race_name.js の _racesHead（rest）が、見出しの HTML の後ろに _venueTraitsHtml(sid) を足す。
//   見出しは場を開くたび・定期更新のたびに書き直されるので、開閉の状態は globalThis._vtOpen に持つ。
//   データは外から来る JSON なので、数値は数値であることを確かめてから出し、文字列は決まった値だけを出す。
//
// Public: _venueTraitsHtml / _vtRefresh / _vtToggle / _vtLead / _vtInLabel / _vtWindRows / _vtLoseHtml

/* global boatBadge, STADIUMS, ACTION_HANDLERS, currentStadium */
'use strict';

var VT_DIR_JA = { tail: '追い風', head: '向かい風', right: '右横風', left: '左横風' };
var VT_DIRS = ['tail', 'head', 'right', 'left'];
var VT_SPEED_JA = { 34: '3〜4m', 5: '5m以上' };
var VT_KIMARITE = ['逃げ', '差し', 'まくり', 'まくり差し']; // data の並びの先頭 4 つ（抜き・恵まれは出さない）
var VT_KIMARITE6 = ['逃げ', '差し', 'まくり', 'まくり差し', '抜き', '恵まれ']; // 決まり手の番号 1〜6
var VT_SEASONS = ['春', '夏', '秋', '冬'];
var VT_WATER = ['淡水', '海水', '汽水'];
var VT_MINUS = '−';

function _vtNum(x) {
  return typeof x === 'number' && Number.isFinite(x) ? x : null;
}

// 1 桁の小数（無ければ「—」）
function _vtFix(x) {
  var n = _vtNum(x);
  return n === null ? '—' : n.toFixed(1);
}

// 符号つき（+1.7 / −4.4 / ±0.0）
function _vtSigned(x) {
  var n = _vtNum(x);
  if (n === null) return '—';
  var r = Math.round(n * 10) / 10;
  if (r === 0) return '±0.0';
  return (r > 0 ? '+' : VT_MINUS) + Math.abs(r).toFixed(1);
}

function _vtInt(x) {
  var n = _vtNum(x);
  return n === null ? '—' : Math.round(n).toLocaleString('ja-JP');
}

function _vtArr(a, len) {
  return Array.isArray(a) && a.length >= len ? a : null;
}

// その場のデータ（無ければ null）
function _vtData(sid) {
  var d = globalThis._venueTraits;
  var id = parseInt(sid, 10);
  if (!d || !d.venues || !d.national || !(id >= 1 && id <= 24)) return null;
  var v = d.venues[String(id)];
  if (!v || !_vtArr(v.win, 6) || _vtNum(v.win[0]) === null) return null;
  if (!_vtArr(d.national.win, 6) || _vtNum(d.national.win[0]) === null) return null;
  return { sid: id, v: v, nat: d.national, period: d.period && typeof d.period === 'object' ? d.period : {} };
}

// 1 コース 1 着率の、全国との差 → 言葉
function _vtInLabel(diff) {
  var d = Math.round(diff * 10) / 10;
  if (d >= 4) return 'インが強い';
  if (d >= 1.5) return 'インやや強い';
  if (d > -1.5) return 'インは全国並み';
  if (d > -4) return 'インやや弱い';
  return 'インが弱い';
}

// たたんだ時の 1〜2 行（HTML）
function _vtLead(v, nat) {
  var c1 = _vtNum(v.win[0]);
  var n1 = _vtNum(nat.win[0]);
  var rank = _vtNum(v.rank);
  var html = '<b>' + _vtInLabel(c1 - n1) + '</b>（1コース1着率 ' + c1.toFixed(1) + '%';
  if (rank !== null && rank >= 1 && rank <= 24) html += '・24場中' + Math.round(rank) + '位';
  html += '）';
  var s3 = v.wind ? _vtNum(v.wind.share3) : null;
  if (s3 !== null) {
    var p = Math.round(s3) + '%';
    html +=
      '・' +
      (s3 >= 60
        ? '風の強い日が多い（3m以上 ' + p + '）'
        : s3 <= 35
          ? '風の弱い日が多い（3m以上 ' + p + '）'
          : '3m以上の風 ' + p);
  }
  return html;
}

function _vtBadge(n) {
  return typeof boatBadge === 'function' ? boatBadge(n) : String(n);
}

// 全国との差が大きい値に色（高い = vt-up / 低い = vt-dn）
function _vtCls(val, base, th) {
  var a = _vtNum(val);
  var b = _vtNum(base);
  if (a === null || b === null) return '';
  var d = Math.round((a - b) * 10) / 10; // 0.1 単位にしてから比べる（8.1 − 6.1 が 2 に満たない、のような誤差を避ける）
  return d >= th ? ' class="vt-up"' : d <= -th ? ' class="vt-dn"' : '';
}

function _vtRow(label, arr, n, cmp, th, cls) {
  var h = '<tr' + (cls ? ' class="' + cls + '"' : '') + '><th>' + label + '</th>';
  for (var i = 0; i < n; i++) h += '<td' + (cmp ? _vtCls(arr[i], cmp[i], th) : '') + '>' + _vtFix(arr[i]) + '</td>';
  return h + '</tr>';
}

// コース別の表
function _vtCourseHtml(v, nat) {
  var h = '<div class="vt-h">コース別（%）</div><div class="vt-scroll"><table class="vt-t"><tr><th></th>';
  for (var c = 1; c <= 6; c++) h += '<th>' + _vtBadge(c) + '</th>';
  h += '</tr>' + _vtRow('1着率', v.win, 6, nat.win, 2);
  h += _vtRow('全国', nat.win, 6, null, 0, 'vt-nat');
  if (_vtArr(v.top2, 6)) h += _vtRow('2連対率', v.top2, 6);
  if (_vtArr(v.top3, 6)) h += _vtRow('3連対率', v.top3, 6);
  return h + '</table></div>';
}

// 決まり手と季節
function _vtKimariteHtml(v, nat) {
  var k = _vtArr(v.kimarite, 4);
  var nk = _vtArr(nat.kimarite, 4);
  if (!k) return '';
  var h = '<div class="vt-h">決まり手（%）</div><div class="vt-scroll"><table class="vt-t"><tr><th></th>';
  for (var i = 0; i < 4; i++) h += '<th>' + VT_KIMARITE[i] + '</th>';
  h += '</tr>' + _vtRow('この場', k, 4, nk, 2);
  if (nk) h += _vtRow('全国', nk, 4, null, 0, 'vt-nat');
  return h + '</table></div>';
}

// 1 コースが負けた時（2026-12-04）。lose1 = { win: [2〜6 コース], c1: [2 着, 3 着], pat: [{c, k, p, s: [[コース, 割合]…]}],
//   tri: [['2-1-3', 割合]…], pay: [1 コースが勝った時, 負けた時] }。割合は、1 コースが負けたレースの中での値（%）
function _vtCourseOk(c, lo) {
  return c !== null && c === Math.round(c) && c >= lo && c <= 6;
}

function _vtLoseHtml(v, nat) {
  var L = v && v.lose1 && typeof v.lose1 === 'object' ? v.lose1 : null;
  var w = L ? _vtArr(L.win, 5) : null;
  if (!w) return '';
  var NL = nat && nat.lose1 && typeof nat.lose1 === 'object' ? nat.lose1 : null;
  var c1 = _vtNum(v.win[0]);
  var h =
    '<div class="vt-h">1コースが負けた時' +
    (c1 !== null && c1 <= 100 ? '（全レースの ' + Math.round(100 - c1) + '%）' : '') +
    '</div>';
  // 勝つコース
  var nw = NL ? _vtArr(NL.win, 5) : null;
  h += '<div class="vt-h2">勝つコース（%）</div><div class="vt-scroll"><table class="vt-t"><tr><th></th>';
  for (var c = 2; c <= 6; c++) h += '<th>' + _vtBadge(c) + '</th>';
  h += '</tr>' + _vtRow('この場', w, 5, nw, 2);
  if (nw) h += _vtRow('全国', nw, 5, null, 0, 'vt-nat');
  h += '</table></div>';
  // 1 コースの艇の着
  var p2 = _vtArr(L.c1, 2);
  if (p2 && _vtNum(p2[0]) !== null && _vtNum(p2[1]) !== null) {
    var n2 = NL ? _vtArr(NL.c1, 2) : null;
    h += '<div>1コースの艇は 2着 <b>' + _vtFix(p2[0]) + '%</b>・3着 <b>' + _vtFix(p2[1]) + '%</b>';
    if (n2 && _vtNum(n2[0]) !== null && _vtNum(n2[1]) !== null)
      h += '（全国 ' + _vtFix(n2[0]) + '%・' + _vtFix(n2[1]) + '%）';
    h += '</div>';
  }
  // 多い勝ち方と、その時の 2 着
  var rows = '';
  (Array.isArray(L.pat) ? L.pat : []).forEach(function (p) {
    if (!p || typeof p !== 'object') return;
    var pc = _vtNum(p.c);
    var pk = _vtNum(p.k);
    var pp = _vtNum(p.p);
    if (!_vtCourseOk(pc, 2) || !(pk !== null && pk === Math.round(pk) && pk >= 1 && pk <= 6) || pp === null) return;
    var sec = [];
    (Array.isArray(p.s) ? p.s : []).forEach(function (x) {
      var sc = Array.isArray(x) ? _vtNum(x[0]) : null;
      var sp = Array.isArray(x) ? _vtNum(x[1]) : null;
      if (_vtCourseOk(sc, 1) && sc !== pc && sp !== null && sec.length < 2)
        sec.push(_vtBadge(sc) + ' ' + Math.round(sp) + '%');
    });
    rows +=
      '<tr><th>' +
      _vtBadge(pc) +
      ' ' +
      VT_KIMARITE6[pk - 1] +
      '</th><td>' +
      _vtFix(pp) +
      '%</td><td>' +
      (sec.length ? sec.join('・') : '—') +
      '</td></tr>';
  });
  if (rows)
    h +=
      '<div class="vt-h2">多い勝ち方と、その時の2着</div><div class="vt-scroll"><table class="vt-t">' +
      '<tr><th>勝ち方</th><th>割合</th><th>2着に多い</th></tr>' +
      rows +
      '</table></div>';
  // 多い 3 連単（コースの並び）
  var tris = [];
  (Array.isArray(L.tri) ? L.tri : []).forEach(function (x) {
    var combo = Array.isArray(x) && typeof x[0] === 'string' && /^[1-6]-[1-6]-[1-6]$/.test(x[0]) ? x[0] : null;
    var tp = Array.isArray(x) ? _vtNum(x[1]) : null;
    if (combo && tp !== null && tris.length < 3) tris.push('<b>' + combo + '</b> ' + _vtFix(tp) + '%');
  });
  if (tris.length) h += '<div>多い3連単: ' + tris.join('・') + '</div>';
  // 配当の中央値
  var pay = _vtArr(L.pay, 2);
  var pw = pay ? _vtNum(pay[0]) : null;
  var pl = pay ? _vtNum(pay[1]) : null;
  if (pw !== null && pl !== null && pw > 0 && pl > 0)
    h +=
      '<div>3連単の配当（中央値）: 1コースが勝つと <b>' +
      _vtInt(pw) +
      '円</b>・負けると <b>' +
      _vtInt(pl) +
      '円</b></div>';
  h +=
    '<div class="vt-note">コースは実際の進入で数えています（艇番ではありません）。割合は、1コースが負けたレースの中での値。' +
    '勝ち方は、3年で100レース以上あるものだけ。</div>';
  return h;
}

function _vtSeasonHtml(v, nat) {
  var s = _vtArr(v.season, 4);
  var ns = _vtArr(nat.season, 4);
  if (!s) return '';
  var h = '<div class="vt-h">季節ごとの1コース1着率（%）</div><div class="vt-scroll"><table class="vt-t"><tr><th></th>';
  for (var i = 0; i < 4; i++) h += '<th>' + VT_SEASONS[i] + '</th>';
  h += '</tr>' + _vtRow('この場', s, 4);
  if (ns) h += _vtRow('全国', ns, 4, null, 0, 'vt-nat');
  return h + '</table></div>';
}

function _vtRoughHtml(v, nat) {
  var parts = [];
  if (_vtNum(v.man) !== null) parts.push('万舟率 <b>' + _vtFix(v.man) + '%</b>（全国 ' + _vtFix(nat.man) + '%）');
  if (_vtNum(v.wakunari) !== null)
    parts.push('枠なり率 <b>' + _vtFix(v.wakunari) + '%</b>（全国 ' + _vtFix(nat.wakunari) + '%）');
  return parts.length ? '<div class="vt-h">荒れやすさ・進入</div><div>' + parts.join('・') + '</div>' : '';
}

function _vtBucketLabel(key) {
  var m = /^(tail|head|right|left)(34|5)$/.exec(String(key));
  return m ? VT_DIR_JA[m[1]] + ' ' + VT_SPEED_JA[m[2]] : '';
}

// 風ごとの 1 コース 1 着率（この場）の行。レース数の多い順。[{key, label, n, pp, rate}]
function _vtWindRows(v) {
  var w = v && v.wind;
  var eff = w && w.eff && typeof w.eff === 'object' ? w.eff : null;
  var calm = w ? _vtNum(w.calm_c1) : null;
  if (!eff || calm === null) return [];
  var rows = [];
  Object.keys(eff).forEach(function (key) {
    var label = _vtBucketLabel(key);
    var e = eff[key];
    var n = e ? _vtNum(e.n) : null;
    var pp = e ? _vtNum(e.c1) : null;
    if (!label || n === null || pp === null || n <= 0) return;
    rows.push({ key: key, label: label, n: n, pp: pp, rate: calm + pp });
  });
  rows.sort(function (a, b) {
    return b.n - a.n || (a.key < b.key ? -1 : 1);
  });
  return rows;
}

function _vtWindHtml(v, nat) {
  var w = v.wind;
  if (!w || typeof w !== 'object') return '';
  var h = '<div class="vt-h">風</div>';
  var s3 = _vtNum(w.share3);
  var s5 = _vtNum(w.share5);
  if (s3 !== null) {
    h += '<div>3m以上の風が吹くレース <b>' + Math.round(s3) + '%</b>';
    if (s5 !== null) h += '（5m以上 ' + Math.round(s5) + '%）';
    var dirs = _vtArr(w.dirs, 4);
    if (dirs) {
      var ds = [];
      VT_DIRS.forEach(function (d, i) {
        var p = _vtNum(dirs[i]);
        if (p !== null && p >= 1) ds.push({ p: p, t: VT_DIR_JA[d] + ' ' + Math.round(p) + '%' });
      });
      ds.sort(function (a, b) {
        return b.p - a.p;
      });
      if (ds.length)
        h +=
          '。吹く時の向き: ' +
          ds
            .map(function (x) {
              return x.t;
            })
            .join('・');
    }
    h += '</div>';
  }
  var se = _vtArr(w.season3, 4);
  if (se) {
    var parts = [];
    for (var i = 0; i < 4; i++) if (_vtNum(se[i]) !== null) parts.push(VT_SEASONS[i] + ' ' + Math.round(se[i]) + '%');
    if (parts.length === 4) h += '<div class="vt-sub">季節ごとの「3m以上」: ' + parts.join('・') + '</div>';
  }
  var ne = nat.wind && nat.wind.eff && typeof nat.wind.eff === 'object' ? nat.wind.eff : null;
  var rows = _vtWindRows(v);
  var calm = _vtNum(w.calm_c1);
  if (rows.length && calm !== null) {
    h +=
      '<div class="vt-h2">風ごとの1コース1着率（この場・推定）</div><div class="vt-scroll"><table class="vt-t">' +
      '<tr><th>風</th><th>レース</th><th>1着率</th><th>差</th><th>全国</th></tr>' +
      '<tr><th>弱い風（0〜2m）</th><td>' +
      _vtInt(w.calm_n) +
      '</td><td>' +
      calm.toFixed(1) +
      '%</td><td>—</td><td>—</td></tr>';
    rows.forEach(function (r) {
      var ncell = ne && ne[r.key] ? _vtArr(ne[r.key].c, 4) : null;
      h +=
        '<tr><th>' +
        r.label +
        '</th><td>' +
        _vtInt(r.n) +
        '</td><td>' +
        r.rate.toFixed(1) +
        '%</td><td' +
        (r.pp >= 1 ? ' class="vt-up"' : r.pp <= -1 ? ' class="vt-dn"' : '') +
        '>' +
        _vtSigned(r.pp) +
        '</td><td class="vt-natc">' +
        _vtSigned(ncell ? ncell[0] : null) +
        '</td></tr>';
    });
    h += '</table></div>';
  }
  if (ne) {
    var body = '';
    VT_DIRS.forEach(function (d) {
      ['34', '5'].forEach(function (s) {
        var e = ne[d + s];
        var c = e ? _vtArr(e.c, 4) : null;
        if (!c) return;
        body += '<tr><th>' + _vtBucketLabel(d + s) + '</th>';
        for (var i = 0; i < 4; i++) {
          var x = _vtNum(c[i]);
          body +=
            '<td' +
            (x !== null && x >= 1 ? ' class="vt-up"' : x !== null && x <= -1 ? ' class="vt-dn"' : '') +
            '>' +
            _vtSigned(x) +
            '</td>';
        }
        body += '</tr>';
      });
    });
    if (body)
      h +=
        '<div class="vt-h2">全国の傾向（弱い風の時と比べた1着率の変化・ポイント）</div><div class="vt-scroll"><table class="vt-t">' +
        '<tr><th>風</th><th>' +
        _vtBadge(1) +
        '</th><th>' +
        _vtBadge(2) +
        '</th><th>' +
        _vtBadge(3) +
        '</th><th>4〜6</th></tr>' +
        body +
        '</table></div>';
  }
  h +=
    '<div class="vt-note">風の数字は、レース番号と季節の違いをそろえ、全国の傾向へ寄せた推定です（その風のレースが少ない場ほど、全国の値に近くなります）。' +
    '右横風はスタンド側から、左横風はバック側から吹く風。</div>';
  return h;
}

function _vtFootHtml(d) {
  var v = d.v;
  var parts = [];
  if (VT_WATER.indexOf(v.water) >= 0)
    parts.push('水面: ' + v.water + (v.tide === true ? '・干満差あり' : v.tide === false ? '・干満差なし' : ''));
  var from = typeof d.period.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.period.from) ? d.period.from : '';
  var to = typeof d.period.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.period.to) ? d.period.to : '';
  var n = _vtNum(v.n);
  if (from && to && n !== null)
    parts.push('集計: ' + from.replace(/-/g, '/') + '〜' + to.replace(/-/g, '/') + '（' + _vtInt(n) + 'レース）');
  return parts.length ? '<div class="vt-note">' + parts.join('。') + '。</div>' : '';
}

// 見出しの下に入れる HTML（データが無い場・未取得の間は ''。未取得なら取りに行く）
function _venueTraitsHtml(sid) {
  var d = _vtData(sid);
  if (!d) {
    // 未取得なら取りに行く（取得済み・取得中・失敗の直後は、_loadVenueTraits の側で何もしない）
    if (typeof globalThis._loadVenueTraits === 'function') globalThis._loadVenueTraits(_vtRefresh);
    return '';
  }
  var open = globalThis._vtOpen === true;
  var name = (typeof STADIUMS !== 'undefined' && STADIUMS[d.sid]) || '';
  return (
    '<div class="vt"><button type="button" class="vt-head" id="vtHead" data-action="vtToggle" aria-expanded="' +
    (open ? 'true' : 'false') +
    '" aria-controls="vtBody"><span class="vt-lead"><span class="vt-tag">場の特徴</span>' +
    _vtLead(d.v, d.nat) +
    '</span><span class="vt-more" id="vtMore">' +
    (open ? '閉じる ▴' : 'くわしく ▾') +
    '</span></button><div class="vt-body" id="vtBody" role="region" aria-label="' +
    name +
    'の特徴"' +
    (open ? '' : ' hidden') +
    '>' +
    _vtCourseHtml(d.v, d.nat) +
    _vtKimariteHtml(d.v, d.nat) +
    _vtLoseHtml(d.v, d.nat) +
    _vtSeasonHtml(d.v, d.nat) +
    _vtRoughHtml(d.v, d.nat) +
    _vtWindHtml(d.v, d.nat) +
    _vtFootHtml(d) +
    '</div></div>'
  );
}

// データが届いた時・chunk が届いた時: レース一覧を開いていれば、見出しを書き直す
function _vtRefresh() {
  if (typeof document === 'undefined') return;
  var page = document.getElementById('pageRaces');
  if (!page || !page.classList || !page.classList.contains('active')) return;
  if (typeof currentStadium === 'undefined' || currentStadium == null) return;
  var head = globalThis._racesHead;
  if (typeof head === 'function') head(currentStadium);
}

// 開く / たたむ（見出しを書き直さず、その場で切り替える）
function _vtToggle() {
  var open = globalThis._vtOpen !== true;
  globalThis._vtOpen = open;
  if (typeof document === 'undefined') return;
  var body = document.getElementById('vtBody');
  var btn = document.getElementById('vtHead');
  var more = document.getElementById('vtMore');
  if (body) body.hidden = !open;
  if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (more) more.textContent = open ? '閉じる ▴' : 'くわしく ▾';
}

// data-action のハンドラ（critical の ACTION_HANDLERS に後から足す）
if (typeof ACTION_HANDLERS === 'object' && ACTION_HANDLERS) {
  ACTION_HANDLERS.vtToggle = function () {
    _vtToggle();
  };
}

globalThis._venueTraitsHtml = _venueTraitsHtml;
globalThis._vtRefresh = _vtRefresh;
globalThis._vtToggle = _vtToggle;
globalThis._vtLead = _vtLead;
globalThis._vtInLabel = _vtInLabel;
globalThis._vtWindRows = _vtWindRows;
globalThis._vtLoseHtml = _vtLoseHtml;
