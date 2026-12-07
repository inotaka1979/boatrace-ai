// Phase 2 完遂続編 (Clearwing patterns): src/reporting/race_detail_boats.js
//
// Reporting 層: レース詳細ページの「出走表」(Macour-style horizontal table)
// セクション (#detailBoats)。race_detail.js から内部分割 (400 行制限遵守)。
//
// build/build.mjs が IIFE bundle して assets/app.js の
//   /* BUILD:REPORTING_RACE_DETAIL_BOATS:START */ ... /* :END */
// に注入する。REST_ONLY (詳細ページ開いた時のみ)。
//
// 呼出シグネチャ:
//   _renderRaceDetailBoats(ctx)
//     ctx = { race, preview, pred, rdForRace, absent }
//   副作用: ctx.boatMap / ctx.pvMap / ctx.etRankMap / ctx.stRankMap を SET する
//          (続く _renderRaceDetailExhibition が共有して使う)
//
// 依存: BOAT_COLORS / BOAT_TEXT / CLASS_COLOR / CLASS_NAME / pf / escText /
//   getRacerForm / racerBadges / motorEvalGrade / renderSeriesCell
//
// Public: _renderRaceDetailBoats

'use strict';

function _renderRaceDetailBoats(ctx) {
  var race = ctx.race;
  var preview = ctx.preview;
  var pred = ctx.pred;
  var rdForRace = ctx.rdForRace;

  // ==========================================
  // 3a. Macour-style 出走表テーブル (horizontal, label column on right, sticky)
  // ==========================================
  var boatsHtml = '';
  if (race && race.boats && Array.isArray(race.boats)) {
    var boatMap = {};
    // D8 (2026-05-17): D6 と同様の null guard。race.boats に null entry 混入時の防御
    race.boats.forEach(function (bt) {
      if (bt && bt.racer_boat_number) boatMap[bt.racer_boat_number] = bt;
    });
    var pvMap = {};
    if (preview && preview.boats) {
      for (var pi = 1; pi <= 6; pi++) {
        if (preview.boats[String(pi)]) pvMap[pi] = preview.boats[String(pi)];
      }
    }

    // Compute ET/ST ranks for highlighting
    var etTimes = [],
      stTimes = [];
    for (var ri = 1; ri <= 6; ri++) {
      var pvi = pvMap[ri];
      etTimes.push({
        boat: ri,
        val:
          pvi && pvi.racer_exhibition_time != null && pvi.racer_exhibition_time > 0
            ? pf(pvi.racer_exhibition_time)
            : 999,
      });
      // ST は 0 以上で小さいほど良い。フライング(負)は最良ではなく失格＝最悪なので
      //   999 に飛ばして上位色付けの対象外にする(従来は負が最速扱いで誤色付けされていた)。
      var _stv = pvi && pvi.racer_start_timing != null ? pf(pvi.racer_start_timing) : 999;
      if (_stv < 0) _stv = 999;
      stTimes.push({ boat: ri, val: _stv });
    }
    etTimes.sort(function (a, b) {
      return a.val - b.val;
    });
    stTimes.sort(function (a, b) {
      return a.val - b.val;
    });
    var etRankMap = {},
      stRankMap = {};
    // 2026-11-29: 値の無い艇 (999) には順位を付けない。展示が届く前は 6 艇とも 999 で、並びが艇番の順のまま残り、
    //   1〜3 号艇の空欄（---）に上位 3 艇の色が付いていた。値のある艇は先に並ぶので、その順位は変わらない。
    etTimes.forEach(function (e, i) {
      if (e.val < 999) etRankMap[e.boat] = i;
    });
    stTimes.forEach(function (e, i) {
      if (e.val < 999) stRankMap[e.boat] = i;
    });

    // 2026-11-25: 選手のセルを押すと選手ページ（racer_fav.js の openRacer）。お気に入り選手には ★。
    var favSet = typeof _favIdSet === 'function' ? _favIdSet() : {};
    // 2026-12-08: 評価（SS〜C）は出走表の上の表にまとめる（選手を縦・評価を横。集計の作り直しが済むまでは出さない）
    boatsHtml = _racerRankTable(boatMap, pvMap, ctx.sid, ctx.absent, favSet);
    boatsHtml += '<div class="section-title">出走表<span class="sec-hint">選手名を押すと選手の成績</span></div>';
    boatsHtml += '<div class="detail-table-wrap"><table class="detail-table">';

    // Row 0: 枠番ヘッダー (boat colors)
    boatsHtml += '<tr>';
    for (var bn = 1; bn <= 6; bn++) {
      boatsHtml +=
        '<td class="boat-col-header" style="background:' +
        BOAT_COLORS[bn] +
        ';color:' +
        BOAT_TEXT[bn] +
        ';border:1px solid ' +
        (bn === 1 ? '#ccc' : 'transparent') +
        '">' +
        bn +
        '号艇</td>';
    }
    boatsHtml += '<th>枠</th></tr>';

    // Row 1: 級別
    boatsHtml += '<tr>';
    for (var bn = 1; bn <= 6; bn++) {
      var bt = boatMap[bn];
      if (!bt) {
        boatsHtml += '<td>-</td>';
        continue;
      }
      var cn = bt.racer_class_number || 4;
      boatsHtml +=
        '<td><span style="background:' +
        CLASS_COLOR[cn] +
        ';color:#fff;padding:1px 6px;border-radius:3px;font-size:11px;font-weight:700">' +
        CLASS_NAME[cn] +
        '</span></td>';
    }
    boatsHtml += '<th>級</th></tr>';

    // Row 2: 登番 + 期(unavailable, show "-")
    boatsHtml += '<tr>';
    for (var bn = 1; bn <= 6; bn++) {
      var bt = boatMap[bn];
      if (!bt) {
        boatsHtml += '<td>-</td>';
        continue;
      }
      var rid = bt.racer_number || 0;
      boatsHtml += '<td><b>' + rid + '</b> <span class="fs-9 c-dim">-期</span></td>';
    }
    boatsHtml += '<th>登番</th></tr>';

    // Row 3: 選手名 (bold, colored by boat number, 16px)
    boatsHtml += '<tr>';
    for (var bn = 1; bn <= 6; bn++) {
      var bt = boatMap[bn];
      if (!bt) {
        boatsHtml += '<td>-</td>';
        continue;
      }
      var nameColor = bn === 1 ? 'var(--text)' : BOAT_COLORS[bn];
      if (bn === 5) nameColor = '#B8860B';
      var m = pred
        ? pred.marks.find(function (x) {
            return x.boat === bn;
          })
        : null;
      var markStr = m ? ' <span style="font-size:11px;color:var(--accent)">' + m.mark + '</span>' : '';
      // 2026-11-29: 欠場の艇は、印の代わりに「欠場」（ctx.absent = 欠場の艇番。race_detail.js が渡す）
      var isAbsent = Array.isArray(ctx.absent) && ctx.absent.indexOf(bn) >= 0;
      if (isAbsent) {
        nameColor = 'var(--text-dim)';
        markStr = ' <span class="absent-tag">欠場</span>';
      }
      var rid = bt.racer_number || 0;
      var photoHtml = rid
        ? '<img class="racer-photo" src="data/photos/' +
          rid +
          '.jpg" loading="lazy" alt="" onerror="this.dataset.broken=\'1\'">'
        : '';
      boatsHtml +=
        (rid
          ? '<td class="racer-link" role="button" tabindex="0" data-action="openRacer" data-arg-id="' + rid + '">'
          : '<td>') +
        photoHtml +
        (rid
          ? '<span class="fav-mark" data-fav-mark="' + rid + '"' + (favSet[String(rid)] ? '' : ' hidden') + '>★</span>'
          : '') +
        '<span style="font-weight:700;font-size:13px;color:' +
        nameColor +
        (isAbsent ? ';text-decoration:line-through' : '') +
        '">' +
        escText(bt.racer_name || '') +
        '</span>' +
        markStr +
        '</td>';
    }
    boatsHtml += '<th>選手</th></tr>';

    // Row 4: 年齢 + 支部 + 体重
    boatsHtml += '<tr>';
    for (var bn = 1; bn <= 6; bn++) {
      var bt = boatMap[bn];
      if (!bt) {
        boatsHtml += '<td>-</td>';
        continue;
      }
      var age = bt.racer_age || '-';
      var branch = bt.racer_branch_name || '-';
      var weight = bt.racer_weight || '-';
      boatsHtml += '<td style="font-size:11px">' + age + '歳/' + escText(branch) + '<br>' + weight + 'kg</td>';
    }
    boatsHtml += '<th>年齢等</th></tr>';

    // Row 4b: F/L count（2026-11-20: ユーザー要望で年齢・体重の直下へ移動）
    boatsHtml += '<tr>';
    for (var bn = 1; bn <= 6; bn++) {
      var bt = boatMap[bn];
      if (!bt) {
        boatsHtml += '<td>-</td>';
        continue;
      }
      var fc = bt.racer_flying_count || 0;
      var lc = bt.racer_late_start_count_in_current_term || 0;
      var flStr = 'F' + fc + '/L' + lc;
      if (fc > 0) flStr = '<span style="color:var(--danger);font-weight:700">F' + fc + '</span>/L' + lc;
      boatsHtml += '<td>' + flStr + '</td>';
    }
    boatsHtml += '<th>F/L</th></tr>';

    // Row 5: バッジ
    boatsHtml += '<tr>';
    for (var bn = 1; bn <= 6; bn++) {
      var bt = boatMap[bn];
      if (!bt) {
        boatsHtml += '<td>-</td>';
        continue;
      }
      var form = getRacerForm(bt.racer_number || 0);
      // X1: 妙味バッジ用に divergence を渡す
      var div = pred && pred.divergence ? pred.divergence[bn] : null;
      var badges = racerBadges(bt, form, div);
      boatsHtml += '<td>' + (badges || '-') + '</td>';
    }
    boatsHtml += '<th>特徴</th></tr>';

    // Row 6: モーター評価 A-E
    boatsHtml += '<tr>';
    for (var bn = 1; bn <= 6; bn++) {
      var bt = boatMap[bn];
      if (!bt) {
        boatsHtml += '<td>-</td>';
        continue;
      }
      var mr = pf(bt.racer_assigned_motor_top_2_percent);
      var me = motorEvalGrade(mr);
      boatsHtml +=
        '<td><span class="' + me.cls + '">' + me.grade + '</span> <span class="dt-me">' + me.label + '</span></td>';
    }
    boatsHtml += '<th>モーター</th></tr>';

    // Row 6b: モーター番号 + 2連率（2026-11-20: ユーザー要望でモーター評価の直下へ移動。highlight pink if >=40%）
    boatsHtml += '<tr>';
    for (var bn = 1; bn <= 6; bn++) {
      var bt = boatMap[bn];
      if (!bt) {
        boatsHtml += '<td>-</td>';
        continue;
      }
      var mNum = bt.racer_assigned_motor_number || '-';
      var mr2 = pf(bt.racer_assigned_motor_top_2_percent);
      var hlCls = mr2 >= 40 ? 'hl-pink' : '';
      boatsHtml +=
        '<td class="' + hlCls + '"><b>' + mNum + '</b><br><span class="fs-9">' + mr2.toFixed(1) + '%</span></td>';
    }
    boatsHtml += '<th>モーター</th></tr>';

    // Row 7: 全国勝率 + 2連率 (highlight pink if >=6.0)
    boatsHtml += '<tr>';
    for (var bn = 1; bn <= 6; bn++) {
      var bt = boatMap[bn];
      if (!bt) {
        boatsHtml += '<td>-</td>';
        continue;
      }
      var wr = pf(bt.racer_national_top_1_percent);
      var t2 = pf(bt.racer_national_top_2_percent);
      var hlCls = wr >= 6.0 ? 'hl-pink' : '';
      boatsHtml +=
        '<td class="' +
        hlCls +
        '"><b>' +
        wr.toFixed(2) +
        '</b><br><span class="fs-9">' +
        t2.toFixed(1) +
        '%</span></td>';
    }
    // 2026-12-08: 「2連:」は見出しへ（6 艇を 1 画面に入れると、セルの幅は 43〜55px）
    boatsHtml += '<th>全国勝率<br>2連率</th></tr>';

    // Row 8: 当地勝率 + 2連率
    boatsHtml += '<tr>';
    for (var bn = 1; bn <= 6; bn++) {
      var bt = boatMap[bn];
      if (!bt) {
        boatsHtml += '<td>-</td>';
        continue;
      }
      var lwr = pf(bt.racer_local_top_1_percent);
      var lt2 = pf(bt.racer_local_top_2_percent);
      var hlCls = lwr >= 6.0 ? 'hl-pink' : '';
      boatsHtml +=
        '<td class="' +
        hlCls +
        '"><b>' +
        lwr.toFixed(2) +
        '</b><br><span class="fs-9">' +
        lt2.toFixed(1) +
        '%</span></td>';
    }
    boatsHtml += '<th>当地勝率<br>2連率</th></tr>';

    // Row 9: 平均ST
    boatsHtml += '<tr>';
    for (var bn = 1; bn <= 6; bn++) {
      var bt = boatMap[bn];
      if (!bt) {
        boatsHtml += '<td>-</td>';
        continue;
      }
      var avgSt = pf(bt.racer_average_start_timing);
      boatsHtml += '<td>' + (bt.racer_average_start_timing != null ? avgSt.toFixed(2) : '---') + '</td>';
    }
    boatsHtml += '<th>平均ST</th></tr>';

    // Row 11: ボート番号 + 2連率 (highlight pink if >=40%)
    boatsHtml += '<tr>';
    for (var bn = 1; bn <= 6; bn++) {
      var bt = boatMap[bn];
      if (!bt) {
        boatsHtml += '<td>-</td>';
        continue;
      }
      var bNum = bt.racer_assigned_boat_number || '-';
      var br2 = pf(bt.racer_assigned_boat_top_2_percent);
      var hlCls = br2 >= 40 ? 'hl-pink' : '';
      boatsHtml +=
        '<td class="' + hlCls + '"><b>' + bNum + '</b><br><span class="fs-9">' + br2.toFixed(1) + '%</span></td>';
    }
    boatsHtml += '<th>ボート</th></tr>';

    // 2026-11-20: 長期集計（scripts/aggregate_racer_stats.py → data/db/racer_stats_view.json）
    boatsHtml += _racerStatsRows(boatMap, pvMap, ctx.sid);

    // F16: 今節成績 (Macool 風) — 14 cells (= 7 days × 2 slots) を縦並べ
    {
      var boatsSeries = [];
      var maxNonNull = 0;
      for (var bn = 1; bn <= 6; bn++) {
        var bt = boatMap[bn];
        var rid = bt ? bt.racer_number || 0 : 0;
        var arr = _seriesSlotsFor(ctx.sid, rdForRace, bn, rid);
        boatsSeries.push(arr);
        for (var i = 0; i < arr.length; i++) {
          if (arr[i] != null && i + 1 > maxNonNull) maxNonNull = i + 1;
        }
      }
      if (maxNonNull > 0) {
        var pairs = Math.ceil(maxNonNull / 2);
        var DAY_LABELS = ['初日', '2日目', '3日目', '4日目', '5日目', '準優', '最終'];
        for (var p = 0; p < pairs; p++) {
          for (var slot = 0; slot < 2; slot++) {
            var idx = p * 2 + slot;
            if (idx >= maxNonNull) break;
            boatsHtml += '<tr>';
            for (var bi = 0; bi < 6; bi++) {
              boatsHtml += renderSeriesCell(boatsSeries[bi][idx]);
            }
            if (slot === 0) {
              var rs = idx + 1 < maxNonNull ? 2 : 1;
              boatsHtml +=
                '<th rowspan="' + rs + '" class="series-day-th">' + (DAY_LABELS[p] || p + 1 + '日目') + '</th>';
            }
            boatsHtml += '</tr>';
          }
        }
      }
    }

    boatsHtml += '</table></div>';
  }
  document.getElementById('detailBoats').innerHTML = boatsHtml;

  // ctx に boats/exhibition で共有する map を書き戻し (続く exhibition section が利用)
  ctx.boatMap = boatMap;
  ctx.pvMap = pvMap;
  ctx.etRankMap = etRankMap;
  ctx.stRankMap = stRankMap;
}

// ---------------------------------------------------------------------------
// 2026-11-20: 今節成績（7 日 × 2 走 = 14 枠）を組み立てる。
//   racedata は 1 日 1 回（朝〜昼）しか取らず、取得後に確定したレースが入らない。翌朝は前日の
//   racedata が残る（getRaceDataForRace は今日の分しか返さない）。そこで
//     1. 今日の racedata（rdForRace）、無ければ series.json（scripts/build_series.py、選手番号で引ける。
//        前日分なら前日が最終日でないときだけ）を土台にし
//     2. 今日の確定結果で今日の枠を埋める（その選手の今日の n 走目 → 今日の n 番目の枠）
var SERIES_SLOTS = 14;

function _seriesDayNum(label) {
  if (!label) return null;
  var s = String(label);
  if (s.indexOf('初日') === 0) return 1;
  var m = s
    .replace(/[０-９]/g, function (c) {
      return String.fromCharCode(c.charCodeAt(0) - 0xfee0);
    })
    .match(/(\d+)\s*日目/);
  return m ? parseInt(m[1], 10) : null;
}

function _stStr(v) {
  if (v == null || v === '') return '';
  var f = parseFloat(v);
  if (isNaN(f)) return '';
  if (f < 0) return 'F';
  return f < 1 ? f.toFixed(2).replace(/^0/, '') : f.toFixed(2);
}

// 前日の series.json から今日の日目（前日が中止なら進まない）
function _seriesNextDay(Ss) {
  return Ss.held === false ? Ss.day : Ss.day + 1;
}

function _seriesSlotsFor(sid, rdForRace, bn, rid) {
  var today = typeof todayStr === 'function' ? todayStr() : '';
  var yday = typeof jstYmd === 'function' ? jstYmd(-1) : '';
  var S = globalThis._seriesData;
  var Ss = S && S.stadiums ? S.stadiums[String(sid)] : null;
  var slots = null;
  var day = null;
  // 土台: 同じ日の series.json（racedata + 取得後の確定結果）> 今日の racedata > 前日の series.json
  if (Ss && S.date === today && rid && Ss.racers[String(rid)]) {
    slots = Ss.racers[String(rid)].slice();
    day = Ss.day;
  }
  if (!slots && rdForRace && rdForRace.boats) {
    var rb = rdForRace.boats.find(function (b) {
      return (rid && b.racer_number === rid) || b.boat_number === bn;
    });
    if (rb) slots = (rb.current_series_results || []).slice();
    day = _seriesDayNum(rdForRace.day_label);
  }
  if (!slots && Ss && S.date === yday && !Ss.final && Ss.day) {
    if (rid && Ss.racers[String(rid)]) slots = Ss.racers[String(rid)].slice();
    day = _seriesNextDay(Ss);
  }
  if (day == null && Ss && Ss.day && !Ss.final)
    day = S.date === today ? Ss.day : S.date === yday ? _seriesNextDay(Ss) : null;
  if (!slots) {
    if (!day) return [];
    slots = [];
  }
  while (slots.length < SERIES_SLOTS) slots.push(null);
  if (!day || day > SERIES_SLOTS / 2 || !rid) return slots;
  // 今日の確定結果で今日の枠を埋める
  var st = programData && programData[sid];
  if (!st) return slots;
  var base = (day - 1) * 2;
  var k = 0;
  var rnos = Object.keys(st).sort(function (a, b) {
    return parseInt(a) - parseInt(b);
  });
  for (var i = 0; i < rnos.length && k < 2; i++) {
    var race = st[rnos[i]];
    var pb =
      race && race.boats
        ? race.boats.find(function (b) {
            return b.racer_number === rid;
          })
        : null;
    if (!pb) continue;
    var res = resultData && resultData[sid] && resultData[sid][rnos[i]];
    if (res && res.isFinished && res.results) {
      var wb = pb.racer_boat_number;
      var rr = res.results.find(function (x) {
        return x.racer_boat_number === wb;
      });
      // 失格・欠場（着順なし）も枠は消費する
      var hasSt = rr && rr.racer_start_timing != null;
      slots[base + k] = {
        waku: wb,
        course: rr && hasSt ? rr.racer_course_number : null,
        place: rr ? rr.place : null,
        st: rr && hasSt ? _stStr(rr.racer_start_timing) : '',
      };
    }
    k++;
  }
  return slots;
}

// ---------------------------------------------------------------------------
// 2026-11-20: 選手・モーターの長期集計（直近 12 か月 / モーター 6 か月）
//   取得は discovery 層 (src/discovery/racer_stats_loader.js)、ここは globalThis._racerStatsView を読むだけ。
// 2026-12-08: 6 艇を 1 画面に並べる（セルの幅 43〜55px）ので、まくり差しは「捲り差し」、数との間は空白（空白で折り返す）
var TECH_SHORT = { 1: '逃げ', 2: '差し', 3: 'まくり', 4: '捲り差し', 5: '抜き', 6: '恵まれ' };
var LOSS_SHORT = { 2: '差され', 3: '捲られ', 4: '捲られ差し', 5: '抜かれ', 6: '恵まれ' };

// 集計が届いたら、開いているレース詳細を描き直す（届く前に描いた分は 4 行が無いため）
function _onRacerStatsLoaded() {
  try {
    var page = document.querySelector('.page.active');
    if (page && page.id === 'pageDetail' && currentStadium && currentRace && typeof openRace === 'function') {
      openRace(currentStadium, currentRace);
    }
  } catch (_) {}
}

function _pct(a, b) {
  return b > 0 ? Math.round((a / b) * 100) + '%' : '-';
}

// 2026-12-08: 日和式の評価（SS〜C）。自前の集計の中の順位（scripts/aggregate_racer_stats.py の build_view）。
//   出走表の中に小さな印を付けると読みにくい（利用者の声）ので、日和の画面と同じ形の表にまとめる:
//   選手を縦に並べ、勝率・平均ST・枠勝率・枠平ST・STズレ・展示信頼・モーターの評価を横に大きな色の印で並べる。
//   集計の作り直しの途中 (window.ranked = false) は、表を出さない。
var EV_CLS = { SS: 'ev-ss', S: 'ev-s', A: 'ev-a', B: 'ev-b', C: 'ev-c' };
var EV_NONE = '<span class="ev-none">-</span>';

function _evPill(letter) {
  var cls = typeof letter === 'string' && Object.prototype.hasOwnProperty.call(EV_CLS, letter) ? EV_CLS[letter] : '';
  return cls ? '<span class="ev-pill ' + cls + '">' + letter + '</span>' : EV_NONE;
}

function _rankedView() {
  var V = globalThis._racerStatsView;
  return V && V.window && V.window.ranked === true ? V : null;
}

// このレースのコース（展示の進入。無ければ艇番）
function _courseOf(pvMap, bn) {
  var pv = pvMap[bn];
  return pv && pv.racer_course_number >= 1 && pv.racer_course_number <= 6 ? pv.racer_course_number : bn;
}

// モーターの評価（場ごと・初卸からの 2 連率）。評価の無いモーターは null
function _motorRank(sid, mno) {
  var V = _rankedView();
  var sm = V && V.motors && mno ? V.motors[String(sid)] : null;
  var mv = sm ? sm[String(mno)] : null;
  return Array.isArray(mv) && mv.length > 4 ? mv[4] : null;
}

// 展示信頼: 展示タイムが 1 番だった時の 1 着率。評価のある選手は印と率、回数が少なく評価の無い選手は率と回数を薄く
function _exCell(ex) {
  if (!Array.isArray(ex) || typeof ex[0] !== 'number' || typeof ex[1] !== 'number') return EV_NONE;
  if (!(ex[0] > 0) || !(ex[1] >= 0) || ex[1] > ex[0]) return EV_NONE;
  var p = ((ex[1] / ex[0]) * 100).toFixed(1);
  var pct = (ex[1] === 0 ? '0' : p === '100.0' ? '100' : p) + '%';
  if (typeof ex[2] === 'string' && Object.prototype.hasOwnProperty.call(EV_CLS, ex[2]))
    return _evPill(ex[2]) + '<span class="ev-sub">' + pct + '</span>';
  return '<span class="ev-sub ev-few">' + pct + '<br>' + ex[0] + '回</span>';
}

function _posInt(v) {
  var n = typeof v === 'number' ? v : parseInt(v, 10);
  return isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

// 2026-12-08: 評価の表は、見出しを押すと たたむ / ひらく（利用者の依頼）。レース詳細は定期の更新で描き直すので、
//   開閉は globalThis._evOpen に持ち、端末にも覚える（次にアプリを開いた時も同じ）。既定は開く。
var EV_OPEN_KEY = 'boatrace_ev_open';

function _evIsOpen() {
  if (typeof globalThis._evOpen !== 'boolean') {
    globalThis._evOpen = !(typeof safeParse === 'function' && safeParse(EV_OPEN_KEY, true) === false);
  }
  return globalThis._evOpen;
}

function _evFoldLabel(open) {
  return open ? 'たたむ ▴' : 'ひらく ▾';
}

// 開く / たたむ（表を描き直さず、その場で切り替える）
function _evToggle() {
  var open = !_evIsOpen();
  globalThis._evOpen = open;
  if (typeof safeSet === 'function') safeSet(EV_OPEN_KEY, open);
  if (typeof document === 'undefined') return;
  var body = document.getElementById('evBody');
  var head = document.getElementById('evHead');
  var fold = document.getElementById('evFold');
  if (body) body.hidden = !open;
  if (head) head.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (fold) fold.textContent = _evFoldLabel(open);
}

// 評価の表（出走表の上）。集計の作り直しが済んでいない時は ''
function _racerRankTable(boatMap, pvMap, sid, absent, favSet) {
  var V = _rankedView();
  if (!V || !V.racers) return '';
  favSet = favSet || {};
  var months = (V.window && V.window.racer_months) || 12;
  var open = _evIsOpen();
  var h =
    '<button type="button" class="ev-head" id="evHead" data-action="evToggle" aria-expanded="' +
    (open ? 'true' : 'false') +
    '" aria-controls="evBody">評価<span class="sec-hint">SS〜C・直近 ' +
    months +
    ' か月の集計</span><span class="ev-fold" id="evFold">' +
    _evFoldLabel(open) +
    '</span></button><div class="ev-body" id="evBody"' +
    (open ? '' : ' hidden') +
    '>' +
    '<div class="ev-wrap"><table class="ev-table"><thead><tr>' +
    '<th class="ev-waku">枠</th><th class="ev-name">登番/支部/級/年齢<br>選手名</th>' +
    '<th>勝率</th><th>平均<br>ST</th><th>枠<br>勝率</th><th>枠<br>平ST</th><th>ST<br>ズレ</th>' +
    '<th>展示<br>信頼</th><th class="ev-mt">モーター</th></tr></thead><tbody>';
  for (var bn = 1; bn <= 6; bn++) {
    var bt = boatMap[bn];
    if (!bt) continue;
    var rid = _posInt(bt.racer_number);
    var age = _posInt(bt.racer_age);
    var isAbsent = Array.isArray(absent) && absent.indexOf(bn) >= 0;
    var rs = rid ? V.racers[String(rid)] : null;
    var course = String(_courseOf(pvMap, bn));
    var cw = rs && rs.cw && Array.isArray(rs.cw[course]) ? rs.cw[course] : null;
    var cst = rs && rs.cst && Array.isArray(rs.cst[course]) ? rs.cst[course] : null;
    // 登番/支部/級/年齢。幅 320 では 2 行に折り返すので、折り返すのは「/」の後だけ（支部の名前の途中で切らない）
    var meta =
      '<i>' +
      (rid || '-') +
      '/</i><wbr><i>' +
      escText(bt.racer_branch_name || '-') +
      '/</i><wbr><i>' +
      (CLASS_NAME[bt.racer_class_number] || '-') +
      '/</i><wbr><i>' +
      (age ? age + '歳' : '-') +
      '</i>';
    // 名前も、折り返すのは姓と名の間だけ（\s は全角の空白も含む）
    var nameHtml = String(bt.racer_name || '')
      .split(/\s+/)
      .filter(Boolean)
      .map(function (part) {
        return '<i>' + escText(part) + '</i>';
      })
      .join(' ');
    // 欠場の艇は、評価の欄をつないで「欠場」とだけ書く（行の高さを変えない）
    var cells = isAbsent
      ? '<td colspan="7" class="ev-out"><span class="absent-tag">欠場</span></td>'
      : '<td>' +
        [
          _evPill(rs && Array.isArray(rs.w) ? rs.w[1] : null),
          _evPill(rs ? rs.sr : null),
          _evPill(cw ? cw[1] : null),
          _evPill(cst ? cst[1] : null),
          _evPill(rs ? rs.zr : null),
          _exCell(rs ? rs.ex : null),
          _evPill(_motorRank(sid, bt.racer_assigned_motor_number)),
        ].join('</td><td>') +
        '</td>';
    h +=
      '<tr><td class="ev-waku ev-w' +
      bn +
      '">' +
      bn +
      '</td>' +
      (rid
        ? '<td class="ev-name racer-link" role="button" tabindex="0" data-action="openRacer" data-arg-id="' + rid + '">'
        : '<td class="ev-name">') +
      '<span class="ev-meta">' +
      meta +
      '</span><span class="ev-nm' +
      (isAbsent ? ' ev-absent' : '') +
      '">' +
      (rid
        ? '<span class="fav-mark" data-fav-mark="' + rid + '"' + (favSet[String(rid)] ? '' : ' hidden') + '>★</span>'
        : '') +
      nameHtml +
      '</span></td>' +
      cells +
      '</tr>';
  }
  return (
    h +
    '</tbody></table></div>' +
    '<details class="ev-help"><summary>評価の見方</summary><div class="ev-note">' +
    '当アプリの集計（直近 ' +
    months +
    ' か月の確定結果）の中の順位です。SS 上位 3%・S 10%・A 30%・B 60%・C それ以下。「-」は出走が少なく評価なし。' +
    '<br>・勝率: 着順点（1 着 10 点〜6 着 1 点）の平均' +
    '<br>・枠: このレースのコース（展示の進入。無ければ艇番）' +
    '<br>・STズレ: 展示と本番の ST の差の小ささ' +
    '<br>・展示信頼: 展示タイムが 1 番だった時の 1 着率（下の数字。薄い字は回数が少なく評価なし）' +
    '<br>・モーター: 場の中で、初卸からの 2 連率' +
    '<br>予想の計算には使っていません。' +
    '</div></details></div>'
  );
}

// data-action のハンドラ（critical の ACTION_HANDLERS に後から足す）
if (typeof ACTION_HANDLERS === 'object' && ACTION_HANDLERS) {
  ACTION_HANDLERS.evToggle = function () {
    _evToggle();
  };
}

// 出走表の追加の行（コース成績 / 決まり手 / ST / 展示比 / モーター）
function _racerStatsRows(boatMap, pvMap, sid) {
  var V = globalThis._racerStatsView;
  if (!V) {
    if (typeof _loadRacerStatsView === 'function') _loadRacerStatsView(_onRacerStatsLoaded);
    return '';
  }
  var rows = { course: '', tech: '', st: '', sz: '', motor: '' };
  for (var bn = 1; bn <= 6; bn++) {
    var bt = boatMap[bn];
    var course = _courseOf(pvMap, bn);
    var rs = bt && bt.racer_number ? V.racers[String(bt.racer_number)] : null;
    var c = rs && rs.c ? rs.c[String(course)] : null;
    // コース成績: 1着率 / 2連対率（出走数）
    rows.course += c
      ? '<td>' + _pct(c[1], c[0]) + '<br><span class="fs-9">2連' + _pct(c[2], c[0]) + ' (' + c[0] + ')</span></td>'
      : '<td>-</td>';
    // 決まり手: 1 コースは逃げ率と負け方、他は勝ち決まり手の内訳
    var tech = '-';
    if (rs && c && c[0] > 0) {
      var kw = (rs.kw && rs.kw[String(course)]) || {};
      if (course === 1) {
        tech = '逃げ ' + _pct(kw['1'] || 0, c[0]);
        var l1 = rs.l1 || {};
        var parts = [];
        Object.keys(l1)
          .sort(function (a, b) {
            return l1[b] - l1[a];
          })
          .slice(0, 2)
          .forEach(function (k) {
            parts.push((LOSS_SHORT[k] || '他') + ' ' + _pct(l1[k], c[0]));
          });
        // 2026-12-06: 負け方は 1 行に 1 つ（12 か月分そろうと、ほぼ全員が 2 つ持つ。横に並べると 1 号艇の列だけ広がる）
        //   2026-12-08: 負け方は少し小さい字 (.dt-s。「捲られ差し」が 55px の列に入る)
        if (parts.length) tech += '<br><span class="dt-s">' + parts.join('<br>') + '</span>';
      } else {
        var ks = Object.keys(kw).sort(function (a, b) {
          return kw[b] - kw[a];
        });
        tech = ks.length
          ? '<span class="dt-s">' +
            ks
              .slice(0, 2)
              .map(function (k) {
                return (TECH_SHORT[k] || '他') + ' ' + kw[k];
              })
              .join('<br>') +
            '</span>'
          : '勝ちなし';
      }
    }
    rows.tech += '<td>' + tech + '</td>';
    // 平均 ST / F 回数。2026-12-08: 展示との平均ズレは別の行（1 つのセルに 4 行は読みにくい）。評価は上の表
    var st = rs && rs.st;
    var sz = rs && rs.sz;
    var stCell = st && st[0] != null ? st[0].toFixed(2) : '-';
    if (st && st[2] > 0) stCell += '<br><span style="color:var(--danger);font-size:11px">F' + st[2] + '</span>';
    rows.st += '<td>' + stCell + '</td>';
    // 展示比: 本番 ST − 展示 ST の平均（3 件以上）
    rows.sz += sz && sz[2] >= 3 ? '<td>' + (sz[0] >= 0 ? '+' : '') + sz[0].toFixed(2) + '</td>' : '<td>-</td>';
    // モーター（場 × 番号、直近 6 か月）: 2連対率（出走数）
    var mno = bt && bt.racer_assigned_motor_number;
    var mv = mno && V.motors && V.motors[String(sid)] ? V.motors[String(sid)][String(mno)] : null;
    rows.motor += mv
      ? '<td>' + _pct(mv[2], mv[0]) + '<br><span class="fs-9">(' + mv[0] + ')</span></td>'
      : '<td>-</td>';
  }
  var win = V.window && V.window.racer_months ? V.window.racer_months : 12;
  // 2026-12-08: 集計の行の前に見出しの行（期間は見出しに 1 回だけ書く）
  return (
    '<tr class="dt-group"><td colspan="7">直近 ' +
    win +
    ' か月の成績（当アプリの集計）</td></tr>' +
    '<tr>' +
    rows.course +
    '<th>コース<br>成績</th></tr>' +
    '<tr>' +
    rows.tech +
    '<th>決まり手</th></tr>' +
    '<tr>' +
    rows.st +
    '<th>平均ST</th></tr>' +
    '<tr>' +
    rows.sz +
    '<th>展示比</th></tr>' +
    '<tr>' +
    rows.motor +
    '<th>モーター<br>2連率<br><span class="fs-9">' +
    ((V.window && V.window.motor_months) || 6) +
    'か月</span></th></tr>'
  );
}

globalThis._renderRaceDetailBoats = _renderRaceDetailBoats;
globalThis._racerStatsRows = _racerStatsRows;
globalThis._racerRankTable = _racerRankTable;
globalThis._evToggle = _evToggle;
globalThis._seriesSlotsFor = _seriesSlotsFor;
