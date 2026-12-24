// 2026-11-29: レース名（予選 / 一般 / 準優勝戦 / 優勝戦 / ドリーム戦 …）の表示（rest bundle）
//
// ユーザー報告「レースが一般戦なのか優勝戦なのかとかがわからない」。
//   番組表の行にはレース名 (race_subtitle) と開催名 (race_title) があるが、アプリはどこにも出していなかった
//   （自前で取った番組表にはレース名の欄そのものが無かった: scripts/scrape_programs.py）。
//   レース一覧のページでは、グレードの印 (SG / G1 …) も位置指定の誤りでヘッダの裏に隠れていた。
//
// 出す場所:
//   - レース一覧（AI 予想・結果一覧）の各行: レース名。優勝戦・準優勝戦は色付き
//   - レース一覧の見出し: 場名・グレード・何日目・開催名
//     （2026-12-24: 場名の行の右に、その場のサイトへのリンク。venue_site.js）
//     （2026-11-29: その下に「場の特徴」。中身は venue_traits.js = 必要な時だけ読む分。_racesHeadTraits）
//   - レース詳細の見出しの下: レース名・距離（1800m 以外の時）・グレード・何日目・開催名
//   - TOP「まもなく締切」: 優勝戦・準優勝戦の時だけ印
//
// critical（openStadium）からは typeof guard で呼ぶ。レース名の無い行（修正前に取った番組表）は何も出さない。
// レース名・開催名は外から来た文字列なので、必ず escText を通す。
//
// Public: _raceNameOf / _raceKind / _raceNameCellHtml / _raceKindTagHtml / _racesHead / _raceInfoLineHtml

/* global programData, raceData, escText, todayStr, STADIUMS, GRADE_CLASS, _ensureRaceDetailChunk */
'use strict';

var RACE_NAME_MAX = 12; // レース名の上限（公式の欄は全角 7 文字まで。想定外の長さで表を崩さない）
var RACE_TITLE_MAX = 40; // 開催名の上限
var RACE_STD_DISTANCE = 1800; // 3 周。これ以外（周回短縮など）の時だけ距離を出す

function _raceText(v, max) {
  if (typeof v !== 'string') return '';
  // 全角の英数・記号は半角にそろえる。同じレースでも、上流 (openapi) の行は半角（「第29回…/G2…」「8っぴータイム」）、
  //   公式ページから取った行は全角（「第２９回…／Ｇ２…」「８っぴータイム」）で届く。
  var s = typeof v.normalize === 'function' ? v.normalize('NFKC') : v;
  s = s.replace(/\s+/g, ' ').trim(); // \s は全角空白（公式ページが幅をそろえるのに使う詰め物）も含む
  return s.length > max ? s.slice(0, max) + '…' : s;
}

// 番組表の行 → レース名（無ければ ''）
function _raceNameOf(race) {
  return _raceText(race && race.race_subtitle, RACE_NAME_MAX);
}

// 開催名（無ければ ''）
function _raceTitleOf(race) {
  return _raceText(race && race.race_title, RACE_TITLE_MAX);
}

// レース名 → 'final'（優勝戦）/ 'semi'（準優勝戦）/ ''（それ以外）
//   「準優進出戦」は準優勝戦へ進む前のレースなので、準優勝戦には数えない。
function _raceKind(name) {
  var s = String(name || '');
  if (s.indexOf('準優') >= 0) return s.indexOf('進出') >= 0 ? '' : 'semi';
  if (s.indexOf('優勝戦') >= 0) return 'final';
  return '';
}

// レース一覧の行に入れるレース名（ブロック。無ければ ''）
function _raceNameCellHtml(race) {
  var n = _raceNameOf(race);
  if (!n) return '';
  var k = _raceKind(n);
  return '<span class="race-kind' + (k ? ' rk-' + k : '') + '">' + escText(n) + '</span>';
}

// 優勝戦・準優勝戦の時だけの小さな印（TOP の帯など、幅の無い所で使う。それ以外は ''）
function _raceKindTagHtml(race) {
  var n = _raceNameOf(race);
  var k = _raceKind(n);
  return k ? ' <span class="rk-chip rk-' + k + '">' + escText(n) + '</span>' : '';
}

function _raceOf(sid, rn) {
  var st = typeof programData !== 'undefined' && programData ? programData[String(sid)] : null;
  return st ? st[String(rn)] || null : null;
}

// 何日目（公式の開催日タブ > 今日の racedata > 前日の今節成績）。分からなければ { text: '' }
function _raceDayInfo(sid) {
  var st = typeof programData !== 'undefined' && programData ? programData[String(sid)] : null;
  var rd = '';
  try {
    if (typeof raceData !== 'undefined' && raceData && raceData.race_date && Array.isArray(raceData.racedata)) {
      var today = typeof todayStr === 'function' ? todayStr() : '';
      if (today && String(raceData.race_date).replace(/-/g, '') === today) {
        for (var i = 0; i < raceData.racedata.length; i++) {
          var r = raceData.racedata[i];
          if (r && r.stadium === parseInt(sid, 10)) {
            rd = r.day_label || (r.day ? r.day + '日目' : '');
            break;
          }
        }
      }
    }
  } catch (_) {}
  var fn = globalThis._stadiumDayInfo;
  if (typeof fn !== 'function') return { text: rd, cls: '' };
  var d = fn(sid, rd, st ? Object.keys(st) : []);
  return { text: d.text || '', cls: d.cls || '' };
}

// グレードの印（一般も文字で出す。TOP の場カードは一般を出さないが、ここは「どういう開催か」を読む場所）
function _raceGradeHtml(race) {
  var g = typeof GRADE_CLASS !== 'undefined' && GRADE_CLASS ? GRADE_CLASS[(race && race.race_grade_number) || 5] : null;
  if (!g) return '';
  return '<span class="rh-grade ' + g.cls + '">' + escText(g.name) + '</span>';
}

function _raceDayHtml(sid) {
  var d = _raceDayInfo(sid);
  return d.text ? '<span class="rh-day' + (d.cls ? ' ' + d.cls : '') + '">' + escText(d.text) + '</span>' : '';
}

// 見出しの下に入れる「場の特徴」（venue_traits.js。必要な時だけ読む分 = app-rest-detail にある）。
//   読み込み前なら何も足さず、届いてから見出しを書き直す（レース一覧を開いた時に、同じ分を先読みしている）。
var _rhTraitsWait = false;
function _racesHeadTraits(sid) {
  var fn = globalThis._venueTraitsHtml;
  if (typeof fn === 'function') return fn(sid);
  if (!_rhTraitsWait && typeof _ensureRaceDetailChunk === 'function') {
    _rhTraitsWait = true;
    _ensureRaceDetailChunk().then(
      function () {
        _rhTraitsWait = false;
        var refresh = globalThis._vtRefresh;
        if (typeof refresh === 'function') refresh();
      },
      function () {
        _rhTraitsWait = false; // 次に見出しを書く時に、もう一度試す
      }
    );
  }
  return '';
}

// 2026-12-16: 見出しの下に入れる「得点率」（公式。series_points.js。場の特徴と同じ app-rest-detail にあるので、
//   読み込み前は何も足さない。読み込みは _racesHeadTraits が待ち、届いたら見出しごと書き直す）
function _racesHeadPoints(sid) {
  var fn = globalThis._seriesPointsHtml;
  return typeof fn === 'function' ? fn(sid) : '';
}

// レース一覧の見出し（#racesTitle）: 場名・グレード・何日目 + 開催名 + 場の特徴 + 得点率
function _racesHead(sid) {
  if (typeof document === 'undefined') return;
  var el = document.getElementById('racesTitle');
  var st = typeof programData !== 'undefined' && programData ? programData[String(sid)] : null;
  if (!el || !st) return;
  var first = st[Object.keys(st)[0]]; // キーは R の番号（整数の形）なので、若い順に並ぶ
  if (!first) return;
  var name = (typeof STADIUMS !== 'undefined' && STADIUMS[parseInt(sid, 10)]) || '場' + sid;
  var title = _raceTitleOf(first);
  // eslint-disable-next-line no-restricted-syntax -- B-05: 場名・開催名は escText 済み、ほかは定数から作った HTML
  el.innerHTML =
    escText(name) +
    ' ' +
    _raceGradeHtml(first) +
    _raceDayHtml(sid) +
    (typeof globalThis._venueSiteHeadHtml === 'function' ? globalThis._venueSiteHeadHtml(sid) : '') +
    (title ? '<div class="rh-title">' + escText(title) + '</div>' : '') +
    _racesHeadTraits(sid) +
    _racesHeadPoints(sid);
}

// レース詳細の見出しの下の 1 行: レース名・距離・グレード・何日目・開催名（何も分からなければ ''）
function _raceInfoLineHtml(sid, rn) {
  var race = _raceOf(sid, rn);
  if (!race) return '';
  var n = _raceNameOf(race);
  var k = _raceKind(n);
  var title = _raceTitleOf(race);
  var dist = Number(race.race_distance);
  var html = '';
  if (n) html += '<span class="rk-chip rk-' + (k || 'plain') + '">' + escText(n) + '</span>';
  if (Number.isFinite(dist) && dist > 0 && dist !== RACE_STD_DISTANCE)
    html += '<span class="ri-dist">' + dist + 'm</span>';
  if (!n && !title) return html;
  return (
    html +
    _raceGradeHtml(race) +
    _raceDayHtml(sid) +
    (title ? '<span class="ri-title">' + escText(title) + '</span>' : '')
  );
}

// レース詳細を開いた時（race_detail.js）: 見出しの下の行を書く。置き場が無ければ何もしない
function _renderRaceInfoLine(sid, rn) {
  if (typeof document === 'undefined') return;
  var el = document.getElementById('detailRaceInfo');
  if (el) el.innerHTML = _raceInfoLineHtml(sid, rn);
}

globalThis._raceNameOf = _raceNameOf;
globalThis._raceKind = _raceKind;
globalThis._raceNameCellHtml = _raceNameCellHtml;
globalThis._raceKindTagHtml = _raceKindTagHtml;
globalThis._racesHead = _racesHead;
globalThis._raceInfoLineHtml = _raceInfoLineHtml;
globalThis._renderRaceInfoLine = _renderRaceInfoLine;
