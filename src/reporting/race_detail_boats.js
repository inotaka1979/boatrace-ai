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
    boatsHtml = '<div class="section-title">出走表<span class="sec-hint">選手名を押すと選手の成績</span></div>';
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
      // 2026-12-08: 場の中の評価（初卸から。集計が届いて作り直しが済んでいる時だけ）
      boatsHtml +=
        '<td class="' +
        hlCls +
        '"><b>' +
        mNum +
        '</b><br><span class="fs-9">' +
        mr2.toFixed(1) +
        '%</span>' +
        _motorRankBadge(ctx.sid, bt.racer_assigned_motor_number) +
        '</td>';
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

    boatsHtml += '</table></div>' + _racerRankNote();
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
//   集計の作り直しの途中 (window.ranked = false) は、勝率・展示信頼の行も評価も出さない。
var RANK_CLS = { SS: 'rk-ss', S: 'rk-s', A: 'rk-a', B: 'rk-b', C: 'rk-c' };

function _rankBadge(letter) {
  var cls =
    typeof letter === 'string' && Object.prototype.hasOwnProperty.call(RANK_CLS, letter) ? RANK_CLS[letter] : '';
  return cls ? '<span class="rk ' + cls + '">' + letter + '</span>' : '';
}

function _num2(v) {
  return typeof v === 'number' && isFinite(v) ? v.toFixed(2) : null;
}

function _rankedView() {
  var V = globalThis._racerStatsView;
  return V && V.window && V.window.ranked === true ? V : null;
}

// モーターの評価（場ごと・初卸から）。番組表のモーター 2 連率（これも初卸から）の横に出す
function _motorRankBadge(sid, mno) {
  var V = _rankedView();
  var sm = V && V.motors && mno ? V.motors[String(sid)] : null;
  var mv = sm ? sm[String(mno)] : null;
  return Array.isArray(mv) && mv.length > 4 ? _rankBadge(mv[4]) : '';
}

// 出走表の下の注記（評価を出した時だけ）
function _racerRankNote() {
  if (!_rankedView()) return '';
  return (
    '<div class="rk-note">' +
    '評価 SS〜C は、当アプリの集計（直近 12 か月の確定結果）の中の順位です（SS 上位 3%・S 10%・A 30%・B 60%・C それ以下）。' +
    '勝率 = 着順点（1 着 10 点〜6 着 1 点）の平均。枠 = このレースのコース。展示比の評価 = 展示と本番の ST の差の小ささ。' +
    '展示信頼 = 展示タイムが 1 番だった時の 1 着率。モーターは場の中で、初卸からの 2 連率で比べます。' +
    '</div>'
  );
}

// 出走表の追加の行（勝率 / コース成績 / 決まり手 / ST / 展示信頼 / モーター）
function _racerStatsRows(boatMap, pvMap, sid) {
  var V = globalThis._racerStatsView;
  if (!V) {
    if (typeof _loadRacerStatsView === 'function') _loadRacerStatsView(_onRacerStatsLoaded);
    return '';
  }
  var ranked = !!_rankedView();
  var rb = ranked
    ? _rankBadge
    : function () {
        return '';
      };
  var rows = { win: '', course: '', tech: '', st: '', sz: '', ex: '', motor: '' };
  for (var bn = 1; bn <= 6; bn++) {
    var bt = boatMap[bn];
    var pv = pvMap[bn];
    var course = pv && pv.racer_course_number >= 1 && pv.racer_course_number <= 6 ? pv.racer_course_number : bn;
    var rs = bt && bt.racer_number ? V.racers[String(bt.racer_number)] : null;
    var c = rs && rs.c ? rs.c[String(course)] : null;
    // 勝率（全コース）と枠勝率（このレースのコース）
    var w = rs && Array.isArray(rs.w) ? rs.w : null;
    var cw = rs && rs.cw ? rs.cw[String(course)] : null;
    var winCell = '-';
    if (w && _num2(w[0]) != null) {
      winCell = '<b>' + _num2(w[0]) + '</b>' + _rankBadge(w[1]);
      if (Array.isArray(cw) && _num2(cw[0]) != null)
        winCell += '<br><span class="fs-9">枠' + _num2(cw[0]) + '</span>' + _rankBadge(cw[1]);
    }
    rows.win += '<td>' + winCell + '</td>';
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
    // 平均 ST（評価）/ 枠平 ST（評価）/ F 回数。2026-12-08: 展示との平均ズレは別の行（1 つのセルに 4 行は読みにくい）
    var st = rs && rs.st;
    var sz = rs && rs.sz;
    var stCell = st && st[0] != null ? st[0].toFixed(2) + rb(rs.sr) : '-';
    var cst = ranked && rs && rs.cst ? rs.cst[String(course)] : null;
    if (st && st[0] != null && Array.isArray(cst) && _num2(cst[0]) != null)
      stCell += '<br><span class="fs-9">枠' + _num2(cst[0]) + '</span>' + rb(cst[1]);
    if (st && st[2] > 0) stCell += '<br><span style="color:var(--danger);font-size:11px">F' + st[2] + '</span>';
    rows.st += '<td>' + stCell + '</td>';
    // 展示比: 本番 ST − 展示 ST の平均（3 件以上）。評価はズレの小ささ
    rows.sz +=
      sz && sz[2] >= 3 ? '<td>' + (sz[0] >= 0 ? '+' : '') + sz[0].toFixed(2) + rb(rs.zr) + '</td>' : '<td>-</td>';
    // 展示信頼: 展示タイムが 1 番だった時の 1 着率（評価）/ 1 番だった回数
    var ex = rs && Array.isArray(rs.ex) ? rs.ex : null;
    rows.ex +=
      ex && ex[0] > 0
        ? '<td>' + _pct(ex[1], ex[0]) + _rankBadge(ex[2]) + '<br><span class="fs-9">1番' + ex[0] + '回</span></td>'
        : '<td>-</td>';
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
    (ranked ? '<tr>' + rows.win + '<th>勝率</th></tr>' : '') +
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
    (ranked ? '<tr>' + rows.ex + '<th>展示<br>信頼</th></tr>' : '') +
    '<tr>' +
    rows.motor +
    '<th>モーター<br>2連率<br><span class="fs-9">' +
    ((V.window && V.window.motor_months) || 6) +
    'か月</span></th></tr>'
  );
}

globalThis._renderRaceDetailBoats = _renderRaceDetailBoats;
globalThis._racerStatsRows = _racerStatsRows;
globalThis._motorRankBadge = _motorRankBadge;
globalThis._racerRankNote = _racerRankNote;
globalThis._seriesSlotsFor = _seriesSlotsFor;
