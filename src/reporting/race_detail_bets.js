// Phase 2 完遂続編 (Clearwing): race detail #detailPrediction 内「買い目」セクション。
// race_detail_prediction.js から内部分割 (400 行制限)。
// 2026-12-17: 予想の根拠（race_detail_reason.js）を足した。2026-12-19: その下に推奨買い目（3 連単・2 連単）も出す + 🔥穴予想 + 裏ページの組。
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
  // 2026-11-20: 買い目が 0 件のとき見出しだけが残り表示が壊れて見えるため、理由を出す。
  //   設定が 0 点なら「買わない設定」、それ以外（EV フィルタで 0 件など）は「該当なし」。
  function _emptyBetsNote(list, settingVal, def) {
    if (list && list.length) return '';
    var msg = _parseBetCount(settingVal, def) === 0 ? '0点（買わない設定）' : '該当なし';
    return '<span class="fs-9 c-dim">' + msg + '</span>';
  }
  if (activePred || progPred) {
    predHtml +=
      '<div style="background:var(--card-bg);border:2px solid var(--accent);border-radius:10px;padding:12px;margin:8px 0">';
    // 2026-12-17: 先頭に「予想の根拠」を出す（利用者の依頼。race_detail_reason.js）。
    if (typeof _renderRaceReason === 'function')
      predHtml += _renderRaceReason({
        pred: activePred || progPred,
        livePred: activePred ? (lockedPred ? ctx.livePred || null : activePred) : progPred,
        race: ctx.race,
        preview: activePred ? ctx.preview || null : null,
        label: activePred ? activePredLabel : '番組予想',
      });
    // 2026-12-19: 予想の根拠の下に「推奨買い目」も出す（利用者の依頼「両方出す」。12/17 に根拠へ置き換えた欄を戻す）。
    predHtml +=
      '<div style="font-weight:700;font-size:14px;color:var(--accent);margin:14px 0 8px;padding-top:10px;border-top:1px solid var(--border)">推奨買い目 <span style="font-size:11px;color:var(--text-dim);font-weight:400">★' +
      activePredLabel +
      'ベース</span></div>';

    // 2026-11-20: 推奨買い目の過去成績を常に併記する（既定の「三連単 確率順 10 点」は控除率 ~25% を
    //   超えて負けており、勝てる買い方として受け取られないように）。
    // 2026-11-30: 2 着・3 着の計算を直した後の値にした（59 日・8,734 レース: 的中 51.45%・回収率 0.773）。
    // 2026-12-01: 全データの集計を予想に入れた後の値にした。docs/BACKTEST.md「全データの集計 (form)」の結果 3
    //   （アプリの実物。2024-12-01〜2026-11-29 の 2 年・110,072 レース・展示あり。重みは 2018-01〜2024-11 だけで
    //   当てはめたもの = この 2 年を見ていない）。的中 53.25%・回収率 0.809、同じ期間の 1 号艇の単勝は 0.905。
    // 2026-12-03: F / L の掛け算を外し、進入の動きと場の印を足した後に測り直した（同じ 2 年・110,066 レース。「外したレースの
    //   なぜなぜ分析」の追記 2）: 的中 53.29%・回収率 0.809。画面の数字（53%・81%）は変わらない。
    //   再計測したら更新する（test_odds_staleness_wind.js が見る）。
    predHtml +=
      '<div style="font-size:12px;color:var(--text-dim);margin-bottom:6px">過去 2 年の検証: 三連単 確率順 10 点の的中率 53%・回収率 ' +
      '<b style="color:var(--danger)">81%</b>（単勝 1 号艇ベタ買い 90%）。長期的には損失になる前提で、参考情報としてお使いください。</div>';
    // 2026-11-20: 買い目の EV に使うオッズの時刻を出す。古い（10 分超）なら EV が過大に出る旨を明示。
    if (raceOdds && typeof _raceOddsAgeMin === 'function') {
      var _oa = _raceOddsAgeMin(raceOdds);
      if (_oa != null) {
        var _stale = _oa > ODDS_STALE_EV_MIN;
        predHtml +=
          '<div style="font-size:12px;margin-bottom:6px;color:' +
          (_stale ? 'var(--danger)' : 'var(--text-dim)') +
          '">オッズ: ' +
          _oa +
          ' 分前に取得' +
          (_stale ? ' ⚠ 古いオッズの EV は過大に出ます（締切直前は人気の組ほど下がる）' : '') +
          '</div>';
      }
    }
    if (activePred && activePred.evSkippedStale) {
      predHtml +=
        '<div style="font-size:12px;margin-bottom:6px;color:var(--danger)">EV モード: オッズが ' +
        ODDS_STALE_EV_MIN +
        ' 分より古いため確率順で選んでいます</div>';
    }
    if (activePred && activePred.trifecta) {
      // 直前予想の買い目
      predHtml +=
        '<div class="bet-label">3連単推奨 <span class="bet-method">[' +
        escText(activePred.methodLabel || '') +
        ']</span></div><div class="bet-combos">';
      activePred.trifecta.forEach(function (t) {
        // FIX: 表示時は常に raceOdds (最新 API) を優先 lookup、
        //   t.odds は predict 時の snapshot で stale になりうるため fallback のみに
        var liveOdds = raceOdds && raceOdds.trifecta ? raceOdds.trifecta[t.combo] : null;
        var odds3 = liveOdds != null ? liveOdds : t.odds != null ? t.odds : null;
        var _hasP = Number.isFinite(t.prob); // 記録から作った旧い行の買い目には確率が無い
        var ev3 = odds3 != null && _hasP ? calcEV(t.prob, odds3) : t.ev != null ? t.ev : null;
        var evHtml = evBadge(ev3);
        // 2026-11-20: EV で選んだ買い目が最新オッズで EV<1 になったら、妙味が消えたことを明示する。
        if (activePred.evApplied && ev3 != null && ev3 < 1) {
          evHtml += '<span style="font-size:11px;color:var(--danger);font-weight:700;margin-left:4px">妙味消失</span>';
        }
        // FIX: 表示書式を .toFixed(1) に統一（穴予想 / オッズテーブルと整合）
        var oddsStr = odds3 != null ? '<span class="odds-val"> ' + Number(odds3).toFixed(1) + '倍</span>' : '';
        // X1: EV モードの場合、Kelly 配分（円）を表示。
        // S-04: ENABLE_STAKE_SUGGESTION が false（既定）の間は賭け金を出さず、
        //   EV / オッズ乖離の「情報」表示に留める（未検証の確率で賭け金を推奨しない）。
        var stakeStr =
          t.stakeYen && !t.stakeSuppressed
            ? '<span style="font-size:11px;color:var(--accent);font-weight:700;margin-left:4px">¥' +
              t.stakeYen.toLocaleString() +
              '</span>'
            : '';
        predHtml +=
          '<span class="bet-chip">' +
          t.combo +
          (_hasP ? ' <span class="fs-9 c-dim">' + (t.prob * 100).toFixed(1) + '%</span>' : '') +
          oddsStr +
          evHtml +
          stakeStr +
          '</span>';
      });
      predHtml += _emptyBetsNote(activePred.trifecta, settings.betCount3, 10);
      predHtml += '</div>';
      // X1: EV モード時の合計投資額表示（S-04: 賭け金推奨が有効なときだけ）
      var _stakeShown = activePred.trifecta.some(function (t) {
        return t.stakeYen && !t.stakeSuppressed;
      });
      if (activePred.evApplied && _stakeShown) {
        var totalStake = activePred.trifecta.reduce(function (a, t) {
          return a + (t.stakeSuppressed ? 0 : t.stakeYen || 0);
        }, 0);
        predHtml +=
          '<div style="font-size:11px;color:var(--accent);margin-top:4px">EV ベース投資合計: ¥' +
          totalStake.toLocaleString() +
          '</div>';
      }
      if (!raceOdds)
        predHtml +=
          '<div style="font-size:11px;color:var(--text-dim);margin-bottom:6px">オッズ未取得 -- 確率ベースの推定値</div>';
      predHtml += '<div class="bet-label">2連単推奨</div><div class="bet-combos">';
      activePred.exacta.forEach(function (t) {
        predHtml += '<span class="bet-chip">' + t.combo + '</span>';
      });
      predHtml += _emptyBetsNote(activePred.exacta, settings.betCount2, 5);
      predHtml += '</div>';
    } else if (progPred) {
      // 番組予想ベースの買い目
      var betCount3 = _parseBetCount(settings.betCount3, 10);
      var betCount2 = _parseBetCount(settings.betCount2, 5);
      // 2026-11-30: 「自動」は確率順（predict_race.js と同じ決め方。番組表だけの予想は EV を使わない）
      var method = resolveBetMethod(settings.betMethod || 'auto', false);
      var progBets = generateBetsV2(progPred.marks, method, betCount3, betCount2);
      predHtml += '<div class="bet-label">3連単推奨</div><div class="bet-combos">';
      progBets.trifecta.forEach(function (t) {
        predHtml +=
          '<span class="bet-chip">' +
          t.combo +
          ' <span class="fs-9 c-dim">' +
          (t.prob * 100).toFixed(1) +
          '%</span></span>';
      });
      predHtml += _emptyBetsNote(progBets.trifecta, settings.betCount3, 10);
      predHtml += '</div>';
      predHtml += '<div class="bet-label">2連単推奨</div><div class="bet-combos">';
      progBets.exacta.forEach(function (t) {
        predHtml += '<span class="bet-chip">' + t.combo + '</span>';
      });
      predHtml += _emptyBetsNote(progBets.exacta, settings.betCount2, 5);
      predHtml += '</div>';
      predHtml +=
        '<div style="font-size:11px;color:#FF9800;margin-top:6px">※展示航走後に最終版の買い目に更新されます</div>';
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
