// Phase 2 完遂続編 (Clearwing): race detail #detailPrediction 内「買い目」セクション。
// race_detail_prediction.js から内部分割 (400 行制限)。
// 確率順 / フォーメーション / BOX + 穴予想 + 着順内訳を含む。
// REST_ONLY。
// 呼出: html = _renderRaceDetailBets({sid, rn, race, pred, progPred, hasRealPreview, raceOdds})
//   呼出側で predHtml += <返り値> する形。

'use strict';

function _renderRaceDetailBets(ctx) {
  var pred = ctx.pred,
    progPred = ctx.progPred;
  var hasRealPreview = ctx.hasRealPreview,
    raceOdds = ctx.raceOdds;
  var predHtml = '';

  // ========= 買い目（直前予想ベースを優先） =========
  var activePred = hasRealPreview && pred ? pred : null;
  var activePredLabel = hasRealPreview ? '直前予想' : '番組予想';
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
    predHtml +=
      '<div style="font-weight:700;font-size:14px;color:var(--accent);margin-bottom:8px">推奨買い目 <span style="font-size:11px;color:var(--text-dim);font-weight:400">★' +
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
        var ev3 = odds3 != null ? calcEV(t.prob, odds3) : t.ev != null ? t.ev : null;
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
          ' <span class="fs-9 c-dim">' +
          (t.prob * 100).toFixed(1) +
          '%</span>' +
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
    //   primary: オッズ30倍+ かつ EV>=1.0（高 EV 推奨）
    //   fallback: primary 0 件のとき オッズ15倍+ から EV 降順で topN を「見送り・参考」として表示
    //             （2026-11-20: 買い目・履歴には入れない）
    //   オッズ未取得時は AI 確率のみで穴コンビ候補を表示
    //   B13 (2026-05-16): 推奨買い目に含まれる combo は穴からは除外し重複表示を防止
    var anaSrc = activePred || progPred;
    // 2026-11-20: 穴狙いも 0 点（買わない）を選べる。0 なら候補を計算せず、その旨だけ出す。
    var anaTopN = Math.min(6, _parseBetCount(settings.betCountAna, 3));
    if (anaSrc && anaSrc.marks && anaTopN === 0) {
      predHtml +=
        '<div style="margin-top:12px;padding:8px;background:rgba(255,87,34,0.08);border-left:3px solid #FF5722;border-radius:6px">' +
        '<div class="bet-label" style="color:#FF5722">🔥 穴予想</div>' +
        '<div class="bet-combos"><span class="fs-9 c-dim">0点（買わない設定）</span></div></div>';
    } else if (anaSrc && anaSrc.marks) {
      var hasAnaOdds = !!(raceOdds && raceOdds.trifecta && Object.keys(raceOdds.trifecta).length > 0);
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
      var anaHtmlBlock = '';
      if (hasAnaOdds) {
        var anaRes = _pickAnaCandidates(anaSrc.marks, raceOdds.trifecta, {
          minOdds: 30,
          minEV: 1.0,
          minOddsLoose: 15,
          topN: anaTopN,
          excludeCombos: _recommendedCombos, // B13
        });
        var picks = anaRes.primary.length > 0 ? anaRes.primary : anaRes.fallback;
        var isPrimary = anaRes.primary.length > 0;
        if (picks.length > 0) {
          // 2026-11-20: 主候補が無いときの高オッズ組は EV<1（期待値が低い）。買い目には入れず
          //   （predictRace の bets.ana も主候補だけ）、「見送り」と明示して参考表示にとどめる。
          var subTitle = isPrimary
            ? 'オッズ30倍+ かつ EV≥1.0'
            : '妙味なし（見送り） — 参考: 高オッズ TOP' + picks.length + '（EV&lt;1・非推奨）';
          anaHtmlBlock =
            '<div style="margin-top:12px;padding:8px;background:rgba(255,87,34,0.08);border-left:3px solid #FF5722;border-radius:6px">';
          anaHtmlBlock +=
            '<div class="bet-label" style="color:#FF5722">🔥 穴予想 <span style="font-size:11px;color:var(--text-dim);font-weight:400">' +
            subTitle +
            '</span></div>';
          anaHtmlBlock += '<div class="bet-combos">';
          picks.forEach(function (p) {
            var evColor = p.ev >= 1.0 ? '#FF5722' : '#999';
            anaHtmlBlock +=
              '<span class="bet-chip">' +
              p.combo +
              ' <span class="fs-9 c-dim">' +
              (p.prob * 100).toFixed(2) +
              '%</span>' +
              '<span class="odds-val"> ' +
              p.odds.toFixed(1) +
              '倍</span>' +
              '<span style="font-size:11px;color:' +
              evColor +
              ';font-weight:700;margin-left:4px">EV ' +
              p.ev.toFixed(2) +
              '</span>' +
              '</span>';
          });
          anaHtmlBlock += '</div></div>';
        }
      } else if (anaSrc.marks.length >= 3) {
        // オッズ未取得: AI 確率分布の中で「1コース絡み以外」の上位 N を 穴候補として提示
        // B13: 推奨買い目との重複を除外
        var dist = buildTrifectaProbDist(anaSrc.marks);
        var top1Boat = anaSrc.marks[0].boat;
        var _recoSet = {};
        _recommendedCombos.forEach(function (c) {
          if (c) _recoSet[String(c)] = true;
        });
        var anaCands = [];
        for (var k in dist) {
          if (!Object.prototype.hasOwnProperty.call(dist, k)) continue;
          if (k.split('-')[0] === String(top1Boat)) continue; // 1着が1番人気以外
          if (_recoSet[k]) continue; // B13: 推奨と重複する combo は除外
          anaCands.push({ combo: k, prob: dist[k] });
        }
        anaCands.sort(function (a, b) {
          return b.prob - a.prob;
        });
        anaCands = anaCands.slice(0, anaTopN);
        if (anaCands.length > 0) {
          anaHtmlBlock =
            '<div style="margin-top:12px;padding:8px;background:rgba(255,87,34,0.08);border-left:3px solid #FF5722;border-radius:6px">';
          anaHtmlBlock +=
            '<div class="bet-label" style="color:#FF5722">🔥 穴予想 <span style="font-size:11px;color:var(--text-dim);font-weight:400">オッズ未取得 — AI 穴コンビ候補</span></div>';
          anaHtmlBlock += '<div class="bet-combos">';
          anaCands.forEach(function (p) {
            anaHtmlBlock +=
              '<span class="bet-chip">' +
              p.combo +
              ' <span class="fs-9 c-dim">' +
              (p.prob * 100).toFixed(2) +
              '%</span>' +
              '</span>';
          });
          anaHtmlBlock += '</div>';
          anaHtmlBlock +=
            '<div style="font-size:11px;color:var(--text-dim);margin-top:4px">※オッズ取得後に EV 評価へ自動更新</div>';
          anaHtmlBlock += '</div>';
        }
      }
      predHtml += anaHtmlBlock;
    }

    predHtml += '</div>';
  }

  return predHtml;
}

globalThis._renderRaceDetailBets = _renderRaceDetailBets;
