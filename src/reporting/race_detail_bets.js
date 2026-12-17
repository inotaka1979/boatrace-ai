// Phase 2 完遂続編 (Clearwing): race detail #detailPrediction 内「買い目」セクション。
// race_detail_prediction.js から内部分割 (400 行制限)。
// 2026-12-17: 推奨買い目（3 連単・2 連単）は出さず、予想の根拠（race_detail_reason.js）+ 🔥穴予想 + 裏ページの組。
// REST_ONLY。
// 呼出: html = _renderRaceDetailBets({sid, rn, race, pred, progPred, hasRealPreview, lockedPred, livePred, preview, raceOdds})
//   呼出側で predHtml += <返り値> する形。

'use strict';

function _renderRaceDetailBets(ctx) {
  var pred = ctx.pred,
    progPred = ctx.progPred;
  var hasRealPreview = ctx.hasRealPreview,
    raceOdds = ctx.raceOdds;
  var predHtml = '';

  // ========= 予想の根拠・穴予想（直前予想ベースを優先） =========
  // 2026-12-08: 確定したレース（記録した締切の時点の予想 = ctx.lockedPred）は、展示の有無に関わらず、記録した買い目を出す
  //   （展示の届かなかったレースで、今の番組表だけの予想の買い目を出していた。成績が判定に使う組と違っていた）
  var lockedPred = !!ctx.lockedPred;
  var activePred = (hasRealPreview || lockedPred) && pred ? pred : null;
  var activePredLabel = lockedPred ? '締切の時点の予想' : hasRealPreview ? '直前予想' : '番組予想';
  if (activePred || progPred) {
    predHtml +=
      '<div style="background:var(--card-bg);border:2px solid var(--accent);border-radius:10px;padding:12px;margin:8px 0">';
    // 2026-12-17: 「推奨買い目」（3 連単・2 連単の組と、過去の検証の注記・オッズの時刻）は出さず、その場所に
    //   「予想の根拠」を出す（利用者の依頼。race_detail_reason.js）。買い目は今までどおり作って記録する
    //   （予想 predictRace の bets.trifecta / exacta。成績・的中の判定と、下の🔥穴予想の重複除外に使う）。
    if (typeof _renderRaceReason === 'function')
      predHtml += _renderRaceReason({
        pred: activePred || progPred,
        livePred: activePred ? (lockedPred ? ctx.livePred || null : activePred) : progPred,
        race: ctx.race,
        preview: activePred ? ctx.preview || null : null,
        label: activePred ? activePredLabel : '番組予想',
      });
    if (!activePred && progPred) {
      // 番組予想ベースの買い目（表示はしない。🔥穴予想から、この組を除くのに使う = 今までと同じ穴の組）
      var betCount3 = _parseBetCount(settings.betCount3, 10);
      var betCount2 = _parseBetCount(settings.betCount2, 5);
      // 2026-11-30: 「自動」は確率順（predict_race.js と同じ決め方。番組表だけの予想は EV を使わない）
      var method = resolveBetMethod(settings.betMethod || 'auto', false);
      var progBets = generateBetsV2(progPred.marks, method, betCount3, betCount2);
    }

    // 🔥 穴予想: レースタイプ非依存、常に表示
    //   2026-12-04: 選び方は predictRace の bets.ana（履歴・成績に入る）と同じ pickAnaBets（bet_generation.js）。
    //   推奨の 3 連単を除き、10 分以内のオッズがある時 = オッズ ANA_MIN_ODDS（15）倍以上の組を AI の確率の高い順、
    //   古い・無い時 = 1 着が◎以外の組を確率の高い順。EV（確率 × オッズ）では選ばず、出さない
    //   （選んだ組の EV は実際の回収率より大きく出ていた。docs/history/2026-12-2.md「🔥穴予想を直す」）。
    //   B13 (2026-05-16): 推奨買い目に含まれる combo は穴からは除外し重複表示を防止
    var anaSrc = activePred || progPred;
    // 2026-11-20: 穴狙いも 0 点（買わない）を選べる。0 なら候補を計算せず、その旨だけ出す。
    var anaTopN = Math.min(6, _parseBetCount(settings.betCountAna, 3));
    if (lockedPred && activePred) {
      // 2026-12-08: 確定したレースは、記録した🔥穴の組（締切の時点の組。成績の判定と同じ組）を出す。今のオッズ・設定で
      //   選び直さない（選び直すと、締切の後のオッズで別の組になり、詳細と成績で穴の的中が食い違っていた）
      var _lockedAna = Array.isArray(activePred.ana) ? activePred.ana : [];
      if (_lockedAna.length) {
        predHtml +=
          '<div style="margin-top:12px;padding:8px;background:rgba(255,87,34,0.08);border-left:3px solid #FF5722;border-radius:6px">' +
          '<div class="bet-label" style="color:#FF5722">🔥 穴予想 <span style="font-size:11px;color:var(--text-dim);font-weight:400">締切の時点の組</span></div>' +
          '<div class="bet-combos">' +
          _lockedAna
            .map(function (c) {
              return '<span class="bet-chip">' + escText(String(c)) + '</span>';
            })
            .join('') +
          '</div></div>';
      }
    } else if (anaSrc && anaSrc.marks && anaTopN === 0) {
      predHtml +=
        '<div style="margin-top:12px;padding:8px;background:rgba(255,87,34,0.08);border-left:3px solid #FF5722;border-radius:6px">' +
        '<div class="bet-label" style="color:#FF5722">🔥 穴予想</div>' +
        '<div class="bet-combos"><span class="fs-9 c-dim">0点（買わない設定）</span></div></div>';
    } else if (anaSrc && anaSrc.marks) {
      // B13: 推奨買い目の combo 一覧を抽出 (excludeCombos に渡す)
      var _recommendedCombos = [];
      if (activePred && Array.isArray(activePred.trifecta)) {
        _recommendedCombos = activePred.trifecta.map(function (t) {
          return t.combo;
        });
      } else if (progPred && progPred.marks) {
        // 番組予想 fallback: 上で組み立てた progBets から取得
        try {
          var _pm = typeof progBets !== 'undefined' && progBets && progBets.trifecta ? progBets.trifecta : [];
          _recommendedCombos = _pm.map(function (t) {
            return t.combo;
          });
        } catch (_) {
          _recommendedCombos = [];
        }
      }
      var _hasAnaOdds = !!(raceOdds && raceOdds.trifecta && Object.keys(raceOdds.trifecta).length > 0);
      var _anaAge = _hasAnaOdds && typeof _raceOddsAgeMin === 'function' ? _raceOddsAgeMin(raceOdds) : null;
      var _anaFresh = _anaAge != null && _anaAge <= ODDS_STALE_EV_MIN;
      var anaRes = pickAnaBets(anaSrc.marks, _anaFresh ? raceOdds.trifecta : null, {
        topN: anaTopN,
        excludeCombos: _recommendedCombos, // B13
      });
      if (anaRes.picks.length > 0) {
        var subTitle =
          anaRes.mode === 'odds'
            ? 'オッズ' + ANA_MIN_ODDS + '倍以上の組を、AIの確率が高い順に'
            : _hasAnaOdds
              ? 'オッズが' + ODDS_STALE_EV_MIN + '分より古いため、AIの確率だけで選択（1着は◎以外）'
              : 'オッズ未取得 — AIの確率だけで選択（1着は◎以外）';
        var anaHtmlBlock =
          '<div style="margin-top:12px;padding:8px;background:rgba(255,87,34,0.08);border-left:3px solid #FF5722;border-radius:6px">';
        anaHtmlBlock +=
          '<div class="bet-label" style="color:#FF5722">🔥 穴予想 <span style="font-size:11px;color:var(--text-dim);font-weight:400">' +
          subTitle +
          '</span></div>';
        anaHtmlBlock += '<div class="bet-combos">';
        anaRes.picks.forEach(function (p) {
          anaHtmlBlock +=
            '<span class="bet-chip">' +
            p.combo +
            ' <span class="fs-9 c-dim">' +
            (p.prob * 100).toFixed(2) +
            '%</span>' +
            (p.odds != null ? '<span class="odds-val"> ' + p.odds.toFixed(1) + '倍</span>' : '') +
            '</span>';
        });
        anaHtmlBlock += '</div>';
        anaHtmlBlock +=
          '<div style="font-size:11px;color:var(--text-dim);margin-top:4px">過去の検証（3点）: 的中 6〜7%・回収率 約80%。' +
          '当たりやすい順で、得をする買い方ではありません。</div>';
        anaHtmlBlock += '</div>';
        predHtml += anaHtmlBlock;
      }
    }

    // 2026-12-15: 裏ページ（lab.html）で選んだ買い方の組（予算があれば金額つき）。選んでいなければ何も出さない
    if (typeof _renderLabPicks === 'function') predHtml += _renderLabPicks(activePred || progPred, raceOdds);

    predHtml += '</div>';
  }

  return predHtml;
}

globalThis._renderRaceDetailBets = _renderRaceDetailBets;
