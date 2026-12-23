// 2026-12-24: 各場（レース場）のサイトへのリンク（rest bundle）
//
// 利用者の依頼「各場のサイトのリンクをつけて」。
//   - 今日レースのある場: レース一覧の見出し（#racesTitle）の場名の行の右に「場のサイト ↗」（race_name.js の _racesHead）
//   - 今日レースの無い場（次節・番組表待ち・中止）: 開くレース一覧が無いので、TOP の場カードを押すとサイトが開く
//     （カードの中のリンクを、CSS の ::after でカード全体に広げる。カード自体は従来どおり div のまま）
//
// 開き方: target="_blank"。iPhone のホーム画面から開いたアプリでは、アプリの上に別の画面で開き、閉じるとアプリに戻る
//   （選手ページの「公式サイトの選手ページを開く」と同じ）。
//
// アドレスは 2026-12-24 に 24 場とも、公式サイト boatrace.jp の「ボートレース場」の一覧にあるリンクと、開いたページの
//   題（「ボートレース◯◯ オフィシャルサイト」など）で確かめた。Worker の VENUE_BASE（points_official.js）と同じ値で、
//   ずれると test_venue_site.mjs が落ちる。
//
// Public: _venueSiteUrl / _venueSiteHeadHtml / _venueSiteCardHtml

/* global STADIUMS */
'use strict';

var VENUE_SITES = [
  'https://www.kiryu-kyotei.com/', // 1 桐生
  'https://www.boatrace-toda.jp/',
  'https://www.boatrace-edogawa.com/',
  'https://www.heiwajima.gr.jp/',
  'https://www.boatrace-tamagawa.com/', // 5 多摩川
  'https://www.boatrace-hamanako.jp/',
  'https://www.gamagori-kyotei.com/',
  'https://www.boatrace-tokoname.jp/',
  'https://www.boatrace-tsu.com/',
  'https://www.boatrace-mikuni.jp/', // 10 三国
  'https://www.boatrace-biwako.jp/',
  'https://www.boatrace-suminoe.jp/',
  'https://www.boatrace-amagasaki.jp/',
  'https://www.n14.jp/', // 14 鳴門
  'https://www.marugameboat.jp/', // 15 丸亀
  'https://www.kojimaboat.jp/',
  'https://www.boatrace-miyajima.com/',
  'https://www.boatrace-tokuyama.jp/',
  'https://www.boatrace-shimonoseki.jp/',
  'https://www.wmb.jp/', // 20 若松
  'https://www.boatrace-ashiya.com/',
  'https://www.boatrace-fukuoka.com/',
  'https://www.boatrace-karatsu.jp/',
  'https://omurakyotei.jp/', // 24 大村
];

// 場の番号 → サイトのアドレス（1〜24 以外は ''）
function _venueSiteUrl(sid) {
  return VENUE_SITES[Number(sid) - 1] || '';
}

function _venueSiteLink(sid, cls, label) {
  var url = _venueSiteUrl(sid);
  if (!url) return '';
  return (
    '<a class="' +
    cls +
    '" href="' +
    url +
    '" target="_blank" rel="noopener noreferrer" aria-label="' +
    STADIUMS[Number(sid)] +
    'のサイトを開く">' +
    label +
    ' ↗</a>'
  );
}

// レース一覧の見出しに入れるリンク
function _venueSiteHeadHtml(sid) {
  return _venueSiteLink(sid, 'rh-site', '場のサイト');
}

// TOP の、今日レースの無い場のカードに入れるリンク
function _venueSiteCardHtml(sid) {
  return _venueSiteLink(sid, 'stadium-site', 'サイト');
}

globalThis._venueSiteUrl = _venueSiteUrl;
globalThis._venueSiteHeadHtml = _venueSiteHeadHtml;
globalThis._venueSiteCardHtml = _venueSiteCardHtml;
// 場カードの描き直しは、この後ろに並ぶ stadium_day.js が読み込みの最後に行う（split_app.py が目印の名前の順に
//   並べるので、目印は REPORTING_SITE_LINKS = REPORTING_STADIUM_DAY より前）
