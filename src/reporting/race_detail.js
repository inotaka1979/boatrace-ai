// Phase 2 完遂続編 (Clearwing patterns): src/reporting/race_detail.js
//
// Reporting 層: レース詳細ページ (#pageDetail) の完全 DOM rendering。
// 単一 712 行の openRace 関数:
//   1. ヘッダ (タイトル / ⭐ / 戻る)
//   2. 天候・水面カード
//   3. 結果カード (確定済の場合)
//   4. 出走表 (6 艇カード)
//   5. 展示カード (展示走行データ)
//   6. AI 予想カード (8 カテゴリ score breakdown + 買い目)
//   7. オッズセクション (renderOddsSection に委譲)
//
// ⚠️ 400 行制限超過 (712 行):
//   Clearwing 規約「単一ファイル 400 行以下」に違反する。
//   理由: 7 セクションは強く coupled (shared locals: pred / result / preview /
//         race / boats / sid / rn / settings 等を多数共有)。安全に内部分割するには
//         data flow を全 sub-function に props として渡す大改修が必要 (~+200 行
//         の signature 拡張)。「先に extract、内部 split は別 PR で安全に進める」
//         戦略を採用 (docs/architecture.md § 9 設計済)。
//   ファイル単独で 712 行残置するが:
//     - canonical assets/app.js から 712 行が外れた (~700 行スリム化)
//     - reporting 層へ責務集約 (分析・データ取得との混在解消)
//     - 退行検知が 1 ファイル完結 (snapshot より大きな変更を検出しやすい)
//
// 次 PR の内部分割案 (docs/architecture.md § 9):
//   _renderRaceHeader (~50)、_renderWeatherCard (~30)、_renderResultCard (~25)、
//   _renderBoatsCard (~210)、_renderExhibitionCard (~70)、_renderPredictionCard (~270)、
//   openRace 本体 (~80) ─ orchestrator として呼出のみ。
//   各 sub-function は明示的に { pred, result, preview, race, boats, sid, rn, settings }
//   を受け取る形に refactor。
//
// build/build.mjs が IIFE bundle して assets/app.js の
//   /* BUILD:REPORTING_RACE_DETAIL:START */ ... /* BUILD:REPORTING_RACE_DETAIL:END */
// に注入する。split_app.py の REST_ONLY_BUILD_MARKERS に登録 — レース詳細を開いた
// 時のみ呼ばれるため critical bundle 入りを避ける。
//
// 依存: あまりに多いため省略 (canonical assets/app.js / 他 src/{analysis,reporting}/
//        bundle / utils の関数・状態を多数参照)。
//
// Public: openRace

'use strict';

// 2026-11-27: 風向の表示。公式の風向の番号はコース図の上の矢印（isHeadWind の説明を参照）なので、方位ではなく
//   「追い風 / 向かい風 / 横風」で出す。区分は採点（score_boat）が使う判定と同じ。
//   横風は艇の進行方向（左 → 右）から見た左右: スタンド側から吹く風（上向きの矢印）が右横風。
function _windDirLabel(wd) {
  wd = +wd;
  if (wd === 17) return '無風';
  if (!(wd >= 1 && wd <= 16)) return '---';
  if (isTailWind(wd)) return '追い風';
  if (isHeadWind(wd)) return '向かい風';
  return wd >= 8 && wd <= 10 ? '左横風' : '右横風';
}

// 1 艇の調整重量 (kg)。数値で返す（外から来た値。表示で toFixed を呼ぶ）。
//   2026-11-27: 欄の名前は取得元で違う（Worker / scraper = racer_adjust_weight、上流 (openapi) = racer_weight_adjustment）。
//   従来は前者だけを読み、上流の行（上流の展示に置き換わった行）では「-」と出ていた。
//   両方ある時は前者（展示の時に公式ページから読んだ値）を使う。上流が展示の後に取った行では同じ値だが、
//   展示の前に取った値（朝の計量）とはまれに違う（この日の本番: 323 艇中 3 艇、0.5kg）。採点・特徴量も同じ順で読む。
function _adjWeightOf(pv) {
  if (!pv) return 0;
  return +(pv.racer_adjust_weight != null ? pv.racer_adjust_weight : pv.racer_weight_adjustment) || 0;
}

// 気象の欄（レース詳細の先頭）。preview が無ければ空文字。
//   2026-11-27: 計測値が 1 つも無い時は、0 を並べずにそう書く。従来は「風: --- 0m 波: 0cm」と出て、
//   無風・波なしと区別が付かなかった（上流の気象が届く前に展示を取ったレースが、この表示だった）。
//   この欄が出るのは展示か気象のどちらかがあるレースだけ（どちらも無いレースは取り込まない: openapi_client の
//   _filterStalePreviews）。つまり計測値が無いのは「展示は出ているのに気象が無い」レース（計測時刻がそのレースの
//   ものと確かめられなかった・気象の読み取りを入れる前に展示を取った）なので、「未取得」とだけ書く。
//   当初は「未取得（展示の後に表示されます）」と出していたが、展示が出ているレースにしか出ない文言だった。
//   値は _pvWeather で数値にしてから出す（外から来た値を画面にそのまま出さない）。
function _weatherBarHtml(preview) {
  if (!preview) return '';
  var w = _pvWeather(preview.weather || preview);
  if (!_wxAny(w)) return '<div class="weather-bar"><span class="weather-item">気象: 未取得</span></div>';
  return (
    '<div class="weather-bar">' +
    '<span class="weather-item">風: ' +
    _windDirLabel(w.wind_direction) +
    ' ' +
    w.wind_speed +
    'm</span>' +
    '<span class="weather-item">波: ' +
    w.wave_height +
    'cm</span>' +
    '<span class="weather-item">気温: ' +
    (w.temperature || '--') +
    '℃</span>' +
    '<span class="weather-item">水温: ' +
    (w.water_temperature || '--') +
    '℃</span>' +
    '</div>'
  );
}

function openRace(sid, rn) {
  // 2026-12-29: 開いているレースの描き直し（オッズ更新・結果や展示が届いた時）では、見ているタブと位置を変えない
  var _dpg = document.getElementById('pageDetail');
  var _again =
    !!(_dpg && _dpg.classList && _dpg.classList.contains('active')) &&
    String(currentStadium) === String(sid) &&
    String(currentRace) === String(rn);
  var _keepY = _again ? window.scrollY || 0 : 0;
  currentStadium = sid;
  currentRace = rn;
  // 直前情報(展示情報テーブル)のオンデマンド補完: bulk previews が朝の一斉展示で
  //   一部の場(三国/唐津/児島 等)を覆えず「展示情報」が丸ごと出ないため、展示窓内で
  //   preview が欠けるレースを開いた瞬間に Worker /beforeinfo-proxy で取り直す。
  if (typeof globalThis._loadPreviewLive === 'function' && typeof globalThis._isPreviewIncomplete === 'function') {
    var _pv = (globalThis.previewData || {})[sid] || {};
    var _pclosed = programData && programData[sid] && programData[sid][rn] && programData[sid][rn].race_closed_at;
    var _pcMs = 0;
    if (_pclosed) {
      var _pm = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(_pclosed);
      if (_pm) _pcMs = Date.UTC(+_pm[1], +_pm[2] - 1, +_pm[3], +_pm[4] - 9, +_pm[5], +_pm[6]);
    }
    // 展示窓(締切-45分〜+15分)で、展示が欠けていれば取りに行く。
    if (
      _pcMs &&
      Date.now() > _pcMs - 45 * 60000 &&
      Date.now() < _pcMs + 15 * 60000 &&
      globalThis._isPreviewIncomplete(_pv[rn] || null)
    ) {
      globalThis._loadPreviewLive(sid, rn);
    }
  }
  // オリジナル展示(一周/まわり足/直線)を Worker 経由でオンデマンド取得(対応場のみ)。
  //   GHA schedule では鮮度不足のため、閲覧した瞬間に最新を取りに行き、取得後に再描画する。
  if (typeof globalThis._loadOrigExhibitionLive === 'function') globalThis._loadOrigExhibitionLive(sid, rn);
  // レース結果のオンデマンド補完: 締切を過ぎたのに結果/払戻が欠けるレースを開いた瞬間に
  //   Worker /result-proxy で取り直す(bulk が夜に止まっても閲覧レースは必ず最新化)。
  if (typeof globalThis._loadResultLive === 'function' && typeof globalThis._isResultIncomplete === 'function') {
    var _rd = (globalThis.resultData || {})[sid] || {};
    var _closed = programData && programData[sid] && programData[sid][rn] && programData[sid][rn].race_closed_at;
    var _closedMs = 0;
    if (_closed) {
      var _m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(_closed);
      if (_m) _closedMs = Date.UTC(+_m[1], +_m[2] - 1, +_m[3], +_m[4] - 9, +_m[5], +_m[6]);
    }
    if (_closedMs && Date.now() > _closedMs + 3 * 60000 && globalThis._isResultIncomplete(_rd[rn] || null)) {
      globalThis._loadResultLive(sid, rn);
    }
  }
  var name = STADIUMS[parseInt(sid)] || '場' + sid;
  var race = programData[sid][rn];
  var closedAt = race ? race.race_closed_at || '' : '';
  var closedTime = closedAt ? closedAt.split(' ')[1] || '' : '';
  if (closedTime) closedTime = closedTime.slice(0, 5);
  // P2-2: 注目レース（⭐）の状態をタイトル横に表示し、切り替えられるようにする。
  //   2026-11-25: 呼び名を「お気に入り」→「注目レース」に。選手の ★（お気に入り選手、racer_fav.js）と区別する。
  var _watched = typeof _isRaceWatched === 'function' ? _isRaceWatched(sid, rn) : false;
  var _starHtml =
    '<button id="raceStarBtn" aria-label="注目レースに登録・解除" title="注目レース（結果の確定を通知）" ' +
    'style="margin-left:8px;background:transparent;border:0;font-size:18px;cursor:pointer;padding:0 4px" ' +
    'data-action="toggleRaceWatched" data-arg-sid="' +
    sid +
    '" data-arg-rn="' +
    rn +
    '">' +
    (_watched ? '⭐' : '☆') +
    '</button>';
  // eslint-disable-next-line no-restricted-syntax -- B-05: name は STADIUMS 定数、rn は数値
  document.getElementById('detailTitle').innerHTML =
    name +
    ' ' +
    rn +
    'R' +
    (closedTime
      ? ' <span style="font-size:12px;color:var(--text-dim);font-weight:400">締切 ' + closedTime + '</span>'
      : '') +
    _starHtml;
  // 2026-11-29: レース名（予選 / 準優勝戦 / 優勝戦 …）・グレード・開催名・何日目（race_name.js）
  var _infoLine = globalThis._renderRaceInfoLine;
  if (typeof _infoLine === 'function') _infoLine(sid, rn);
  document.getElementById('detailBack').onclick = function () {
    openStadium(sid);
  };
  // P0-4: 詳細画面を開く度にデフォルトタブ（出走表）にリセット（同じレースの描き直しの時は、そのまま）
  if (!_again && typeof _showDetailTab === 'function') _showDetailTab('lineup');

  var preview = previewData && previewData[sid] && previewData[sid][rn] ? previewData[sid][rn] : null;
  var result = resultData && resultData[sid] && resultData[sid][rn] ? resultData[sid][rn] : null;
  var pred = predictRace(sid, parseInt(rn));
  var livePred = pred; // 2026-12-17: 今の予想（締切の時点の予想に置き換えた後も、予想の根拠の計算に使う）
  // F19c + 2026-09-06: 終了済レースは履歴の pred_snapshot（締切時点の予想）を優先する。
  //   user 報告「終了したレースの予想が保持されず消える」の修正: 旧実装は
  //   (a) sid/rn の型 (数値 vs 文字列) 不一致で snapshot が見つからず、
  //   (b) snapshot が無いと事後再計算 or 「展示データ未取得」で非表示 になっていた。
  var _lockedPred = false;
  if (result && result.isFinished) {
    // 2026-12-08: レース一覧と同じく、結果を記録に付ける（記録が無ければ作る）。的中の判定を成績とそろえるため
    if (pred && typeof savePrediction === 'function') savePrediction(todayStr(), sid, rn, pred, result);
    var _lk = _findLockedPred(sid, rn, pred);
    if (_lk) {
      pred = _lk;
      _lockedPred = true;
    }
  }
  var raceOdds = getOddsForRace(sid, rn);
  var popularity = calcPopularity(raceOdds);
  var rdForRace = getRaceDataForRace(sid, rn);

  document.getElementById('oddsRefreshBtn').style.display = 'inline-block';
  updateOddsUI();

  // Weather
  var weatherHtml = _weatherBarHtml(preview);
  var _wxBar = weatherHtml; // 天気だけ（中止のレースはオッズ古さの警告を出さない）
  // FIX: オッズデータの実スクレイプ経過を詳細画面トップに警告表示
  //   "0秒前" は GitHub Pages からの fetch 時刻であり、cron が止まると
  //   JSON 内のオッズは何時間も古い可能性がある（ユーザの混乱の主因）
  // 2026-11-20: bulk の updated_at だけでなく、このレースの live 取得時刻 (_live_at) も見る
  //   （live が新しければ bulk が古くても警告しない）。
  var _osmRace = typeof _raceOddsAgeMin === 'function' && raceOdds ? _raceOddsAgeMin(raceOdds) : null;
  if (_osmRace != null || (oddsData && oddsData.updated_at)) {
    var _ot = _osmRace != null ? Date.now() - _osmRace * 60000 : Date.parse(oddsData.updated_at);
    if (!isNaN(_ot)) {
      var _osm = Math.round((Date.now() - _ot) / 60000);
      if (_osm >= 30) {
        var _hh = _osm >= 60 ? Math.floor(_osm / 60) + '時間' + (_osm % 60) + '分' : _osm + '分';
        weatherHtml =
          '<div style="background:#FFEBEE;border:2px solid #D32F2F;border-radius:8px;padding:10px;margin:8px 0;color:#D32F2F;font-weight:700;font-size:13px;text-align:center">⚠ オッズが ' +
          _hh +
          '前のスナップショットです<br><span style="font-size:11px;font-weight:400">レース直前の市場と乖離している可能性があります</span></div>' +
          weatherHtml;
      }
    }
  }
  // 2026-11-20: 中止・順延のレースは展示もオッズも出ないので、その旨を先頭に出す（オッズ古さの警告は出さない）
  if (typeof _raceCancelled === 'function' && _raceCancelled(sid, rn)) {
    weatherHtml =
      '<div style="background:#FFEBEE;border:2px solid #C62828;border-radius:8px;padding:10px;margin:8px 0;color:#C62828;font-weight:700;font-size:14px;text-align:center">このレースは中止になりました<br><span style="font-size:11px;font-weight:400">展示・オッズ・結果は出ません（予想は参考表示）</span></div>' +
      _wxBar;
  }
  // 2026-11-29: 欠場の艇がいれば、先頭に出す（見分け方は score_helpers.js の raceAbsentBoats。終わったレースは
  //   結果の着順コードも見る）。予想と買い目は、欠場の艇を外して作っている。表示中の予想が、欠場が分かる前に
  //   保存した締切時点の予想（欠場の艇に印がある）の時は、そう書く。
  var absentList = absentBoatList(raceAbsentBoats(race, preview, result));
  if (absentList.length) {
    var _abNames = absentList
      .map(function (n) {
        var b = ((race && race.boats) || []).filter(function (x) {
          return x && x.racer_boat_number === n;
        })[0];
        return n + '号艇' + (b && b.racer_name ? ' ' + escText(b.racer_name) : '');
      })
      .join('、');
    var _abInPred =
      !!pred &&
      Array.isArray(pred.marks) &&
      pred.marks.some(function (m) {
        return m && absentList.indexOf(m.boat) >= 0;
      });
    weatherHtml =
      '<div class="absent-note">' +
      _abNames +
      ' は欠場です<br><span>' +
      (_abInPred ? '表示中の予想は、欠場が分かる前のものです' : '予想と買い目から外しています') +
      '</span></div>' +
      weatherHtml;
  }
  document.getElementById('detailWeather').innerHTML = weatherHtml;

  // Result
  var resHtml = '';
  if (result && result.isFinished && result.results && result.results.length > 0) {
    // 2026-05-24 fix: places.length < 3 で places[2].racer_boat_number が
    //   TypeError → openRace が途中 throw して詳細画面が完成しない事故。
    //   stadium_pages.js の D8 fix と同じパターン。filter + slice で防御。
    var _rawPlaces = Array.isArray(result.results) ? result.results : [];
    // 2026-12-08: 着順は 1〜6 だけ（7 以上は失格・欠場などの印）
    var places = _rawPlaces
      .filter(function (p) {
        return p && Number.isFinite(p.place) && p.place >= 1 && p.place <= 6 && p.racer_boat_number;
      })
      .sort(function (a, b) {
        return a.place - b.place;
      });
    resHtml = '<div class="result-box"><div class="result-title">レース結果</div>';
    resHtml += '<div class="result-places">';
    places.slice(0, 3).forEach(function (p) {
      resHtml += p.place + '着' + boatBadge(p.racer_boat_number) + ' ';
    });
    resHtml += '</div>';
    if (result.technique_number)
      resHtml +=
        '<div style="font-size:11px;margin-bottom:6px">決まり手: <b>' +
        (TECHNIQUE[result.technique_number] || '---') +
        '</b></div>';
    if (result.refund) {
      ['trifecta', 'trio', 'exacta'].forEach(function (type) {
        var label = type === 'trifecta' ? '3連単' : type === 'trio' ? '3連複' : '2連単';
        if (result.refund[type]) {
          result.refund[type].forEach(function (r) {
            resHtml +=
              '<div class="refund-row"><span class="refund-label">' +
              label +
              ' ' +
              escText(r.combination) +
              // 2026-11-20: 頭が円記号ではなくバックスラッシュ（"\1,520"）で表示されていた
              '</span><span class="refund-val">¥' +
              (r.amount || r.payout || 0).toLocaleString() +
              '</span></div>';
          });
        }
      });
    }
    // 2026-12-08: 的中は、記録した予想（締切の時点の買い目と🔥穴の組）を、成績と同じ判定（_raceOutcome / _betsHit。
    //   同着・失格・結果の訂正も同じ扱い）で決める。記録の無いレースは、成績に数えていないので判定を出さない。
    var _out = typeof _raceOutcome === 'function' ? _raceOutcome(result) : null;
    if (pred && _lockedPred && _out) {
      var _tb = (pred.trifecta || []).map(function (t) {
        return t.combo;
      });
      var hit = _betsHit(_tb, _out.tri).hit;
      var anaHit = _betsHit(pred.ana, _out.tri).hit;
      var banner =
        hit && anaHit ? '3連単 的中! ＋ 🔥穴予想 的中!' : hit ? '3連単 的中!' : anaHit ? '🔥穴予想 的中!' : '不的中';
      resHtml +=
        '<div style="margin-top:8px;font-size:14px;font-weight:700;text-align:center" class="' +
        (hit || anaHit ? 'hit' : 'miss') +
        '">' +
        banner +
        '</div>';
      // 2026-12-10: 結果の後に作った予想も成績に数える（利用者の依頼）。どの予想かだけを小さく添える
      if (pred.backfilled) {
        resHtml +=
          '<div class="c-dim" style="margin-top:2px;font-size:11px;text-align:center">結果が出た後に作った予想です</div>';
      }
    } else if (pred && !_out) {
      resHtml +=
        '<div style="margin-top:8px;font-size:11px;color:var(--text-dim);text-align:center">' +
        '結果データ取得中 (着順 ' +
        places.length +
        '/3 件)</div>';
    }
    resHtml += '</div>';
  }
  document.getElementById('detailResult').innerHTML = resHtml;

  // ==========================================
  // 3a. Macour-style 出走表 → src/reporting/race_detail_boats.js に外出し
  //    (boatMap / pvMap / etRankMap / stRankMap を ctx 経由で書き戻し、
  //     続く exhibition section が共有して使用)
  // ==========================================
  var _ctxBoats = {
    race: race,
    preview: preview,
    pred: pred,
    rdForRace: rdForRace,
    absent: absentList, // 2026-11-29: 欠場の艇番（出走表の選手名に「欠場」と出す）
    sid: sid, // 2026-11-20: モーター集計 (場 × 番号) の参照に使う
    rn: rn, // 2026-11-20: 今節成績の補完（_seriesSlotsFor）
  };
  _renderRaceDetailBoats(_ctxBoats);
  var pvMap = _ctxBoats.pvMap;
  var etRankMap = _ctxBoats.etRankMap;
  var stRankMap = _ctxBoats.stRankMap;

  // ==========================================
  // 3b. 展示情報テーブル
  // ==========================================
  // オリジナル展示（各場サイト由来の一周/まわり足/直線、対応場のみ）。waku -> {lap,turn,straight}
  var _oeRace = ((globalThis._origExhibIndex || {})[sid] || {})[rn] || null;
  var _hasOe = false;
  if (_oeRace) {
    for (var _ob in _oeRace) {
      var _oeb = _oeRace[_ob];
      if (_oeb && ((_oeb.lap_time || 0) > 0 || (_oeb.turn_time || 0) > 0 || (_oeb.straight_time || 0) > 0)) {
        _hasOe = true;
        break;
      }
    }
  }

  // オリジナル展示(一周/まわり足/直線)の順位マップ。展示タイム同様、値が小さい
  //   (速い)ほど上位。waku -> rank(0,1,2,...)。上位3つを hl-rank1/2/3 で色付け。
  function _oeRankMap(field) {
    var arr = [];
    for (var b = 1; b <= 6; b++) {
      var v = (_oeRace && _oeRace[b] && _oeRace[b][field]) || 0;
      if (v > 0) arr.push([b, v]);
    }
    arr.sort(function (a, c) {
      return a[1] - c[1];
    });
    var m = {};
    for (var i = 0; i < arr.length; i++) m[arr[i][0]] = i;
    return m;
  }
  var _lapRk = _hasOe ? _oeRankMap('lap_time') : {};
  var _turnRk = _hasOe ? _oeRankMap('turn_time') : {};
  var _strRk = _hasOe ? _oeRankMap('straight_time') : {};
  function _oeCls(rk) {
    return rk === 0 ? 'hl-rank1' : rk === 1 ? 'hl-rank2' : rk === 2 ? 'hl-rank3' : '';
  }

  var exhHtml = '';
  // 2026-07-19: preview 必須を撤廃し「preview または オリジナル展示」があれば描画。
  //   旧条件 (preview && preview.boats) は、上流 previews 破損 (7/17) 以降
  //   preview が欠けるレースでオリジナル展示列ごとセクションが消える実障害
  //   (常滑で報告)。pvMap 欠損は各セルが "---" で安全に描画される。
  if ((preview && preview.boats) || _hasOe) {
    exhHtml = '<div class="section-title">展示情報</div>';
    exhHtml += '<div class="detail-table-wrap"><table class="exhibition-table">';
    // F12: 展示テーブルに「持ペラ / 部品交換 / 調整重量」を追加
    // オリジナル展示対応場では 一周/まわり足/直線 列を追加（boatrace.jp 公式には無い実測値）
    // 桐生(1)は周回タイムを「半周」で独自計測する（値が ~18s で他場の一周 ~37s と桁が違う）。
    //   lap_time に格納しているが見出しは実態に合わせて「半周」と表示し誤認を防ぐ。
    var _lapLabel = String(sid) === '1' ? '半周' : '一周';
    exhHtml +=
      '<thead><tr><th>枠</th><th>ST</th><th>展示</th><th>チルト</th>' +
      (_hasOe ? '<th>' + _lapLabel + '</th><th>まわり足</th><th>直線</th>' : '') +
      '<th>整備</th><th>調整</th></tr></thead><tbody>';

    for (var bn = 1; bn <= 6; bn++) {
      var pv = pvMap[bn];
      // 一部の場(住之江等)は boatrace.jp 直前情報が未取得でも、オリジナル展示ページ側に
      //   ST/展示タイムがある。preview が欠ければ OE 由来の値でフォールバックする。
      var _oebST = (_oeRace && _oeRace[bn]) || {};
      var stVal =
        pv && pv.racer_start_timing != null ? pv.racer_start_timing : _oebST.st_time != null ? _oebST.st_time : null;
      var etVal =
        pv && pv.racer_exhibition_time != null && pv.racer_exhibition_time > 0
          ? pv.racer_exhibition_time
          : (_oebST.ex_time || 0) > 0
            ? _oebST.ex_time
            : null;
      var tiltVal = pv && pv.racer_tilt_adjustment != null ? pv.racer_tilt_adjustment : null;
      var propVal = pv && pv.racer_propeller ? pv.racer_propeller : '';
      var partsVal = pv && pv.racer_parts_replaced ? pv.racer_parts_replaced : '';
      var adjVal = _adjWeightOf(pv);

      // Rank coloring for ET
      var etRk = etRankMap[bn];
      var etCls = etRk === 0 ? 'hl-rank1' : etRk === 1 ? 'hl-rank2' : etRk === 2 ? 'hl-rank3' : '';
      // Rank coloring for ST
      var stRk = stRankMap[bn];
      var stCls = stRk === 0 ? 'hl-rank1' : stRk === 1 ? 'hl-rank2' : stRk === 2 ? 'hl-rank3' : '';

      var stDisp = stVal !== null ? '.' + String(Math.abs(pf(stVal) * 100).toFixed(0)).padStart(2, '0') : '---';
      if (stVal !== null && pf(stVal) < 0) stDisp = 'F' + stDisp;

      // 整備表示: プロペラと部品交換の合成
      var maintDisp = '';
      if (propVal)
        maintDisp +=
          '<span style="background:#FFF3E0;color:#E65100;padding:1px 4px;border-radius:2px;font-size:11px">P' +
          escText(propVal) +
          '</span> ';
      if (partsVal)
        maintDisp +=
          '<span style="background:#E3F2FD;color:#1565C0;padding:1px 4px;border-radius:2px;font-size:11px;font-weight:700">⚙' +
          escText(partsVal) +
          '</span>';
      if (!maintDisp) maintDisp = '<span style="color:#CCC">-</span>';

      // 調整重量: > 0 なら警告色
      var adjDisp =
        adjVal > 0
          ? '<span style="color:var(--warn);font-weight:700">+' + adjVal.toFixed(1) + '</span>'
          : '<span style="color:#CCC">-</span>';

      exhHtml += '<tr>';
      exhHtml +=
        '<td style="background:' +
        BOAT_COLORS[bn] +
        ';color:' +
        BOAT_TEXT[bn] +
        ';font-weight:700;border:1px solid ' +
        (bn === 1 ? '#ccc' : 'transparent') +
        '">' +
        bn +
        '</td>';
      exhHtml += '<td class="' + stCls + '">' + stDisp + '</td>';
      exhHtml += '<td class="' + etCls + '">' + (etVal !== null ? etVal : '---') + '</td>';
      exhHtml += '<td>' + (tiltVal !== null ? tiltVal : '---') + '</td>';
      if (_hasOe) {
        var _oeb2 = _oeRace[bn] || {};
        var _lap = (_oeb2.lap_time || 0) > 0 ? _oeb2.lap_time.toFixed(2) : '---';
        var _turn = (_oeb2.turn_time || 0) > 0 ? _oeb2.turn_time.toFixed(2) : '---';
        var _str = (_oeb2.straight_time || 0) > 0 ? _oeb2.straight_time.toFixed(2) : '---';
        exhHtml +=
          '<td class="' +
          _oeCls(_lapRk[bn]) +
          '">' +
          _lap +
          '</td>' +
          '<td class="' +
          _oeCls(_turnRk[bn]) +
          '">' +
          _turn +
          '</td>' +
          '<td class="' +
          _oeCls(_strRk[bn]) +
          '">' +
          _str +
          '</td>';
      }
      exhHtml += '<td class="fs-9">' + maintDisp + '</td>';
      exhHtml += '<td>' + adjDisp + '</td>';
      exhHtml += '</tr>';
    }
    exhHtml += '</tbody></table></div>';
    // オリジナル展示(各場サイトの実測 一周/まわり足/直線)が取れた場はその旨、未対応場は注記。
    //   2026-12-06: 対応している場でまだ取れていない時（展示の前・場のサイトから取れない時）は「未対応」と
    //   書かない（唐津のサイトの作り替えで取れなかった間、唐津が未対応と出ていた）。
    var _oeSupported =
      !!(globalThis._OE_VENUES && globalThis._OE_VENUES[sid]) || !!(globalThis._OE_FMT && globalThis._OE_FMT[sid]);
    if (_hasOe) {
      exhHtml +=
        '<div style="font-size:11px;color:var(--text-dim);margin-top:4px">' +
        _lapLabel +
        '・まわり足・直線は当該場オフィシャルサイトのオリジナル展示（実測）</div>';
    } else if (_oeSupported) {
      exhHtml +=
        '<div style="font-size:11px;color:var(--text-dim);margin-top:4px">※ ' +
        _lapLabel +
        '・まわり足・直線（場のサイトのオリジナル展示）は、まだ届いていません（展示の後に取ります）</div>';
    } else {
      exhHtml +=
        '<div style="font-size:11px;color:var(--text-dim);margin-top:4px">※ この場は一周・まわり足・直線のオリジナル展示に未対応（boatrace.jp 公式には非掲載）</div>';
    }

    // Course entry grid (preview 無しで OE のみの場合は null ガード)
    if (preview && preview.boats) {
      var courseEntries = [];
      var hasCourse = false;
      for (var ci = 1; ci <= 6; ci++) {
        var cpv = preview.boats[String(ci)];
        var cn = cpv && cpv.racer_course_number != null ? cpv.racer_course_number : ci;
        if (cpv && cpv.racer_course_number != null) hasCourse = true;
        courseEntries.push({ boat: ci, course: cn });
      }
      if (hasCourse) {
        courseEntries.sort(function (a, b) {
          return a.course - b.course;
        });
        exhHtml +=
          '<div style="margin:8px 0;text-align:center;font-size:11px;font-weight:700;color:var(--text-sub)">進入コース</div>';
        exhHtml += '<div class="course-grid">';
        courseEntries.forEach(function (e) {
          exhHtml +=
            '<div class="course-entry" style="background:' +
            BOAT_COLORS[e.boat] +
            ';color:' +
            BOAT_TEXT[e.boat] +
            ';border:1px solid ' +
            (e.boat === 1 ? '#ccc' : 'transparent') +
            '">' +
            e.boat +
            '</div>';
        });
        exhHtml += '</div>';
      }
    }
  }
  document.getElementById('detailExhibition').innerHTML = exhHtml;

  // ==========================================
  // 3c. 2段階AI予想セクション → src/reporting/race_detail_prediction.js に外出し
  // ==========================================
  _renderRaceDetailPrediction({
    sid: sid,
    rn: rn,
    race: race,
    pred: pred,
    lockedPred: _lockedPred,
    livePred: livePred,
    preview: preview,
    result: result,
    popularity: popularity,
    raceOdds: raceOdds,
  });

  // ==========================================
  // 3d + 3e + 3f. Odds sections
  // ==========================================
  document.getElementById('detailOdds').innerHTML = renderOddsSection(sid, rn, raceOdds, pred, race);

  showPage('detail');
  if (_keepY) window.scrollTo(0, _keepY);

  // rt-fix3 P0-2 (2026-06-27): 閲覧中レースは常に live オッズ取得を試みる。
  //   従来は bulk oddsData.updated_at が 5 分以内なら skip だったが、bulk 全体が新しくても
  //   「いま開いたこの 1 レース」が live オッズを持つとは限らない（bulk は GH Pages 由来で
  //   cron 間引きにより数時間 stale のことも）。_kickOffLiveOddsRefresh は 30s/レース throttle
  //   + in-flight dedupe 済、/odds-proxy は edge cache 15s なので常時発火で安全。
  try {
    _kickOffLiveOddsRefresh(sid, rn);
  } catch (_) {}
}

// globalThis export (REST_ONLY)

// 2026-09-06: 終了済レース用に、履歴の pred_snapshot から表示用 pred を組み立てる。
//   sid/rn は数値/文字列が混在して呼ばれる (openStadium は Object.keys の文字列、
//   openRace は dataset 由来) ため parseInt で突合する。snapshot に無い項目は live 予想で補う。
//   戻り値 null = 該当エントリ無し（呼出側は live 予想のまま）。
function _findLockedPred(sid, rn, livePred) {
  try {
    var s = parseInt(sid),
      r = parseInt(rn);
    var today = todayStr();
    var h = safeParse('boatrace_history', []);
    // 2026-12-08: 行の選び方は一覧・成績と同じ（_pickHistoryEntry。同じレースの行が 2 つある古いデータでも同じ行）
    var e = null;
    if (typeof _pickHistoryEntry === 'function') e = _pickHistoryEntry(h, today, s, r);
    else
      for (var i = h.length - 1; i >= 0; i--) {
        if (h[i] && h[i].date === today && parseInt(h[i].stadium) === s && parseInt(h[i].race) === r) {
          e = h[i];
          break;
        }
      }
    if (!e) return null;
    var snap = e.pred_snapshot;
    if (!snap && e.actual && e.actual.length && typeof _snapshotFromEntry === 'function') {
      snap = _snapshotFromEntry(e); // FA-1 期の旧エントリ: 保存済みフィールドから復元
    }
    if (!snap || !Array.isArray(snap.marks) || !snap.marks.length) return null;
    var lp = livePred || {};
    var liveMarkByBoat = {};
    (lp.marks || []).forEach(function (m) {
      if (m && m.boat) liveMarkByBoat[m.boat] = m.mark;
    });
    var marks = snap.marks.map(function (m) {
      return Object.assign({}, m, { mark: m.mark || liveMarkByBoat[m.boat] || '' });
    });
    // 2026-12-08: 買い目・🔥穴は記録した組（成績が判定に使う組）。snapshot に無い旧い行も、記録の組から作る
    //   （今の予想 = 締切の後に計算し直した組は使わない）
    var combos = function (list) {
      return (Array.isArray(list) ? list : []).map(function (c) {
        return { combo: c };
      });
    };
    return {
      marks: marks,
      trifecta: snap.trifecta || combos(e.trifecta_bets),
      exacta: snap.exacta || combos(e.exacta_bets),
      ana: Array.isArray(e.ana_bets) ? e.ana_bets.slice() : [],
      raceType: snap.raceType || lp.raceType,
      typeCls: snap.typeCls || lp.typeCls,
      typeLabel: snap.typeLabel || lp.typeLabel,
      confidence: snap.confidence != null ? snap.confidence : lp.confidence,
      confStars: snap.confStars != null ? snap.confStars : lp.confStars,
      scenarios: snap.scenarios || lp.scenarios,
      locked: true,
      restored: !!snap.restored,
      // 裏ページで選んだ買い方の、記録した組（lab_picks.js の _renderLabRecord。成績が数える組と同じものを出す）
      lab:
        e.lab_bets2 || e.lab_bets || e.lab_m || e.lab_na
          ? { b2: e.lab_bets2, b1: e.lab_bets, wait: !!e.lab_m, na: e.lab_na }
          : null,
      backfilled: !!e.backfilled, // 結果の後に作った予想（2026-12-10 から成績に数える。詳細に小さく添える）
    };
  } catch (_) {}
  return null;
}
globalThis._findLockedPred = _findLockedPred;

globalThis.openRace = openRace;
globalThis._windDirLabel = _windDirLabel;
globalThis._weatherBarHtml = _weatherBarHtml;
globalThis._adjWeightOf = _adjWeightOf;
