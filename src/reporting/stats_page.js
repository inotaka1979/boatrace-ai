// Phase 2 完遂続き (Clearwing patterns): src/reporting/stats_page.js
//
// Reporting 層: 成績タブ (#pageStats) の rendering。本日の集計サマリ + 券種別 +
// レースタイプ別 + 場別 + データ整合性警告 を組み立て、Chart.js (動的 import) で
// 日別的中率棒グラフを描画する。
//
// build/build.mjs が IIFE bundle して assets/app.js の
//   /* BUILD:REPORTING_STATS_PAGE:START */ ... /* BUILD:REPORTING_STATS_PAGE:END */
// に注入する。split_app.py の REST_ONLY_BUILD_MARKERS に登録 → 成績タブを開かない
// 限り評価されないため critical bundle に載せない。
//
// 依存 (canonical assets/app.js の top-level):
//   calcTodayStats / _rateColor / escText / _runLazyBackfillOnce / safeParse / _loadChartLib
//   resultData / statsChart / capabilities / Chart (動的 import 後)
//   todayStr / labStrategyLabel（app-rest の lab_picks.js。無ければ id のまま）
//
// Public (globalThis に export):
//   renderStats / renderStatsChart / _labStatsHtml（2026-12-15: 裏ページで選んだ買い方の成績）

'use strict';

function renderStats() {
  // PF-3: 成績タブ open 時に backfill を即時実行（lazy 起動）
  if (typeof _runLazyBackfillOnce === 'function') _runLazyBackfillOnce('stats tab opened');
  // 設計者A P1: history 未 load 中は skeleton placeholder を出して「読込中…」放置を防ぐ
  //   resultData が空 = まだ Phase 2 lazy load 完了前と推定
  if (
    !resultData ||
    (Array.isArray(resultData) && resultData.length === 0) ||
    (typeof resultData === 'object' && Object.keys(resultData).length === 0)
  ) {
    var sumEl = document.getElementById('statSummary');
    var recEl = document.getElementById('statRecovery');
    var skel =
      '<div class="stat-card" style="background:linear-gradient(90deg,#eee 25%,#f5f5f5 50%,#eee 75%);background-size:200% 100%;animation:skel 1.2s ease-in-out infinite"><div class="stat-num">…</div><div class="stat-label">読込中</div></div>';
    // eslint-disable-next-line no-restricted-syntax -- B-05: 静的 skeleton 文字列
    if (sumEl && !sumEl.innerHTML.trim()) sumEl.innerHTML = skel + skel + skel;
    if (recEl && !recEl.innerHTML.trim()) {
      var rows = '';
      for (var i = 0; i < 3; i++)
        rows +=
          '<tr><td class="bg-light">&nbsp;</td><td class="bg-light">&nbsp;</td><td class="bg-light">&nbsp;</td><td class="bg-light">&nbsp;</td><td class="bg-light">&nbsp;</td></tr>';
      // eslint-disable-next-line no-restricted-syntax -- B-05: rows は下の escText(ss.name) 済み
      recEl.innerHTML = '<table style="width:100%"><tbody>' + rows + '</tbody></table>';
    }
    // 既存のフロー（calcTodayStats → 描画）にそのまま委ねる。result 0件でも 0件として描画される。
  }
  var s = calcTodayStats();

  // ヘッダ: 本日サマリ
  var triRate3 = s.tri.invest > 0 ? Math.round((s.tri.payout / s.tri.invest) * 100) : 0;
  // eslint-disable-next-line no-restricted-syntax -- B-05: 補間は集計数値のみ
  document.getElementById('statSummary').innerHTML =
    '<div class="stat-card"><div class="stat-num" style="color:var(--accent)">' +
    s.total +
    '</div><div class="stat-label">本日 判定済</div></div>' +
    '<div class="stat-card"><div class="stat-num" style="color:var(--gold)">' +
    s.tri.hits +
    '</div><div class="stat-label">3連単的中</div></div>' +
    '<div class="stat-card"><div class="stat-num" style="color:' +
    (triRate3 >= 100 ? 'var(--success)' : 'var(--danger)') +
    '">' +
    triRate3 +
    '%</div><div class="stat-label">3連単回収率</div></div>';

  // 2026-12-10: 結果の後に作った予想 (backfilled) も成績に数える（利用者の依頼。calcTodayStats）。その件数を内訳として出す。
  var _bf = document.getElementById('statLeakageNote');
  if (_bf) {
    if (s.backfilled > 0) {
      _bf.textContent =
        'うち、結果が出た後に作った予想 ' +
        s.backfilled +
        ' 件（締切の前・締切の時点の予想を記録できなかったレース）。';
      _bf.style.display = 'block';
    } else {
      _bf.style.display = 'none';
    }
  }

  var recHtml = '';

  // 券種別 (本日)
  recHtml += '<div class="card" class="p-overflow-hidden">';
  recHtml += '<div class="card-header-row">本日 券種別</div>';
  recHtml += '<table class="recovery-table">';
  recHtml += '<thead><tr><th>券種</th><th>的中</th><th>投資</th><th>回収</th><th>回収率</th></tr></thead><tbody>';
  var triR = s.tri.invest > 0 ? Math.round((s.tri.payout / s.tri.invest) * 100) : 0;
  var triHitRate = s.total > 0 ? ((s.tri.hits / s.total) * 100).toFixed(0) : '-';
  recHtml +=
    '<tr><td><b>3連単</b></td><td>' +
    s.tri.hits +
    ' (' +
    triHitRate +
    '%)</td><td>¥' +
    s.tri.invest.toLocaleString() +
    '</td><td>¥' +
    s.tri.payout.toLocaleString() +
    '</td><td class="' +
    _rateColor(triR) +
    '">' +
    triR +
    '%</td></tr>';
  // 2026-12-10: 2連単の行は、2連単を買ったレースがある時だけ出す（設定で 0 点 = 買わない時に、赤い 0% を出さない。
  //   🔥穴と同じ）。的中率の分母は 2連単を買ったレースの数。途中で設定を変えた日は「対象 N R」を添える。
  var exaRaces = s.exa.races || 0;
  if (exaRaces > 0) {
    var exaR = s.exa.invest > 0 ? Math.round((s.exa.payout / s.exa.invest) * 100) : 0;
    var exaHitRate = ((s.exa.hits / exaRaces) * 100).toFixed(0);
    recHtml +=
      '<tr><td><b>2連単</b>' +
      (exaRaces < s.total
        ? '<br><span style="font-size:11px;color:var(--text-dim)">対象 ' + exaRaces + 'R</span>'
        : '') +
      '</td><td>' +
      s.exa.hits +
      ' (' +
      exaHitRate +
      '%)</td><td>¥' +
      s.exa.invest.toLocaleString() +
      '</td><td>¥' +
      s.exa.payout.toLocaleString() +
      '</td><td class="' +
      _rateColor(exaR) +
      '">' +
      exaR +
      '%</td></tr>';
  }
  // B14: 🔥穴予想 行（ana_bets が登録された R のみカウント、推奨買い目とは独立）
  if (s.ana && s.ana.races > 0) {
    var anaR = s.ana.invest > 0 ? Math.round((s.ana.payout / s.ana.invest) * 100) : 0;
    var anaHitRate = s.ana.races > 0 ? ((s.ana.hits / s.ana.races) * 100).toFixed(0) : '-';
    recHtml +=
      '<tr><td><b style="color:#FF5722">🔥穴予想</b><br><span style="font-size:11px;color:var(--text-dim)">対象 ' +
      s.ana.races +
      'R</span></td><td>' +
      s.ana.hits +
      ' (' +
      anaHitRate +
      '%)</td><td>¥' +
      s.ana.invest.toLocaleString() +
      '</td><td>¥' +
      s.ana.payout.toLocaleString() +
      '</td><td class="' +
      _rateColor(anaR) +
      '">' +
      anaR +
      '%</td></tr>';
  }
  // 合計行 (2026-07-05: 🔥穴予想も合算。旧実装は穴行を表に出しながら合計は
  //   3連単+2連単のみで、穴の的中・払戻が合計に反映されない矛盾があった)
  var anaInv = s.ana ? s.ana.invest : 0;
  var anaPay = s.ana ? s.ana.payout : 0;
  var anaHits = s.ana ? s.ana.hits : 0;
  var totInv = s.tri.invest + s.exa.invest + anaInv;
  var totPay = s.tri.payout + s.exa.payout + anaPay;
  var totRate = totInv > 0 ? Math.round((totPay / totInv) * 100) : 0;
  var net = totPay - totInv;
  recHtml +=
    '<tr style="background:#F8F8F8;font-weight:700"><td>合計</td><td>' +
    (s.tri.hits + s.exa.hits + anaHits) +
    '</td><td>¥' +
    totInv.toLocaleString() +
    '</td><td>¥' +
    totPay.toLocaleString() +
    '<br><span style="font-size:11px;color:' +
    (net >= 0 ? 'var(--success)' : 'var(--danger)') +
    '">(' +
    (net >= 0 ? '+' : '') +
    '¥' +
    net.toLocaleString() +
    ')</span></td><td class="' +
    _rateColor(totRate) +
    '">' +
    totRate +
    '%</td></tr>';
  recHtml += '</tbody></table></div>';

  // 2026-12-15: 裏ページで選んだ買い方（本日 + 記録が残っている日すべて）。上の券種別・合計には入れない
  recHtml += _labStatsHtml();

  // レースタイプ別 (本日)
  recHtml += '<div class="card" class="p-overflow-hidden">';
  recHtml += '<div class="card-header-row">本日 レースタイプ別 (3連単)</div>';
  recHtml += '<table class="recovery-table">';
  recHtml += '<thead><tr><th>タイプ</th><th>R数</th><th>的中</th><th>的中率</th><th>回収率</th></tr></thead><tbody>';
  var typeLabels = { honmei: '⚡本命', middle: '📊混戦', ana: '🔥穴' };
  ['honmei', 'middle', 'ana'].forEach(function (t) {
    var ts = s.typeStats[t];
    var hr = ts.total > 0 ? ((ts.hit3 / ts.total) * 100).toFixed(0) : '-';
    var rr = ts.invest > 0 ? Math.round((ts.payout3 / ts.invest) * 100) : 0;
    recHtml +=
      '<tr><td>' +
      typeLabels[t] +
      '</td><td>' +
      ts.total +
      '</td><td>' +
      ts.hit3 +
      '</td><td>' +
      hr +
      '%</td><td class="' +
      _rateColor(rr) +
      '">' +
      rr +
      '%</td></tr>';
  });
  recHtml += '</tbody></table></div>';

  // 場別 全場 (本日)
  var stadArr = [];
  for (var sid in s.stadiumStats) stadArr.push(s.stadiumStats[sid]);
  // 回収率の高い順
  stadArr.forEach(function (ss) {
    ss.rate3 = ss.invest3 > 0 ? Math.round((ss.payout3 / ss.invest3) * 100) : 0;
    ss.rate2 = ss.invest2 > 0 ? Math.round((ss.payout2 / ss.invest2) * 100) : 0;
  });
  stadArr.sort(function (a, b) {
    return b.rate3 - a.rate3;
  });

  if (stadArr.length > 0) {
    recHtml += '<div class="card" class="p-overflow-hidden">';
    recHtml += '<div class="card-header-row">本日 場別 (回収率順)</div>';
    recHtml += '<table class="recovery-table">';
    recHtml +=
      '<thead><tr><th>場</th><th>R数</th><th>3連的中</th><th>3連投資</th><th>3連回収</th><th>3連率</th></tr></thead><tbody>';
    stadArr.forEach(function (ss) {
      var hr = ss.total > 0 ? ((ss.hit3 / ss.total) * 100).toFixed(0) : '-';
      recHtml +=
        '<tr><td><b>' +
        escText(ss.name) +
        '</b></td><td>' +
        ss.total +
        '</td><td>' +
        ss.hit3 +
        ' (' +
        hr +
        '%)</td><td>¥' +
        ss.invest3.toLocaleString() +
        '</td><td>¥' +
        ss.payout3.toLocaleString() +
        '</td><td class="' +
        _rateColor(ss.rate3) +
        '">' +
        ss.rate3 +
        '%</td></tr>';
    });
    recHtml += '</tbody></table></div>';
  }

  // F18: データ整合性 警告（的中だが payout 未取得の件）
  var w = s.warnings;
  if (w.tri_zero.length > 0 || w.exa_zero.length > 0) {
    recHtml += '<div class="card" style="padding:12px;background:#FFF3E0;border-left:4px solid var(--warn)">';
    recHtml += '<div style="font-weight:700;color:#E65100;margin-bottom:6px">⚠ データ整合性の警告</div>';
    if (w.tri_zero.length > 0) {
      recHtml +=
        '<div style="font-size:11px;margin-bottom:4px">3連単的中だが払戻未取得: <b>' +
        w.tri_zero.length +
        '件</b></div>';
      recHtml += '<div style="font-size:11px;color:var(--text-sub)">' + escText(w.tri_zero.join(', ')) + '</div>';
    }
    if (w.exa_zero.length > 0) {
      recHtml +=
        '<div style="font-size:11px;margin-top:6px;margin-bottom:4px">2連単的中だが払戻未取得: <b>' +
        w.exa_zero.length +
        '件</b></div>';
      recHtml += '<div style="font-size:11px;color:var(--text-sub)">' + escText(w.exa_zero.join(', ')) + '</div>';
    }
    recHtml +=
      '<div style="font-size:11px;color:var(--text-dim);margin-top:6px">※ 該当レースの結果データが Open API / 自前スクレイパーにまだ反映されていない可能性。「更新」を押すと再取得・再補完されます。</div>';
    recHtml += '</div>';
  }

  document.getElementById('statRecovery').innerHTML = recHtml;
  // 旧 statDetail（重複情報）と statChart は空に
  var sd = document.getElementById('statDetail');
  if (sd) sd.innerHTML = '';
  var sc = document.getElementById('statsChart');
  if (sc && sc.parentNode) {
    sc.parentNode.style.display = 'none';
  }
}
function renderStatsChart() {
  var ctx = document.getElementById('chartAccuracy');
  if (!ctx) return;
  // PD-13b: Chart.js が未ロードならまず読み込んで再帰呼出
  capabilities.refresh('chart');
  if (!capabilities.has('chart')) {
    _loadChartLib().then(renderStatsChart, function (_err) {
      var parent = ctx.parentNode;
      if (parent)
        parent.innerHTML =
          '<div style="padding:20px;text-align:center;color:#999;font-size:11px">グラフ描画ライブラリの読込に失敗しました</div>';
    });
    return;
  }
  if (statsChart) statsChart.destroy();
  var history = safeParse('boatrace_history', []); // PA-5
  var byDate = {};
  history.forEach(function (h) {
    if (!h.actual) return;
    if (!byDate[h.date]) byDate[h.date] = { total: 0, hit: 0 };
    byDate[h.date].total++;
    if (h.trifecta_hit) byDate[h.date].hit++;
  });
  var dates = Object.keys(byDate).sort().slice(-14);
  var rates = dates.map(function (d) {
    return byDate[d].total > 0 ? (byDate[d].hit / byDate[d].total) * 100 : 0;
  });

  statsChart = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: dates.map(function (d) {
        return d.slice(4, 6) + '/' + d.slice(6);
      }),
      datasets: [
        {
          data: rates,
          backgroundColor: 'rgba(33,150,243,0.5)',
          borderColor: '#2196F3',
          borderWidth: 1,
          borderRadius: 4,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 0 },
      plugins: {
        legend: { display: false },
        title: { display: true, text: '日別3連単的中率(%)', color: '#666', font: { size: 11 } },
      },
      scales: {
        x: { ticks: { font: { size: 9 }, color: '#999' }, grid: { display: false } },
        y: {
          beginAtZero: true,
          max: 100,
          ticks: {
            font: { size: 9 },
            color: '#999',
            callback: function (v) {
              return v + '%';
            },
          },
          grid: { color: 'rgba(0,0,0,0.06)' },
        },
      },
    },
  });
}

// globalThis export (REST_ONLY)
/**
 * 裏ページで選んだ買い方ごとの成績（履歴の lab_res = {id: [投資, 払戻, 的中]}。critical の _labJudge が付ける）。
 * 選びも記録も無ければ ''。数えるのは、選んだ後に予想を残し、結果が出たレースだけ。
 * @param {Array<any>=} history - 省略時は端末の履歴
 * @param {string=} today - 省略時は今日
 */
function _labStatsHtml(history, today) {
  if (!history) history = typeof safeParse === 'function' ? safeParse('boatrace_history', []) : [];
  if (!today) today = typeof todayStr === 'function' ? todayStr() : '';
  var hasSel = false;
  try {
    hasSel = !!(typeof localStorage !== 'undefined' && localStorage.getItem('boatrace_lab_picks'));
  } catch (_) {}
  var day = {},
    all = {},
    order = [],
    days = {},
    why = { n: 0, before: 0, noOdds: 0 };
  var add = function (/** @type {any} */ box, /** @type {string} */ id, /** @type {Array<number>} */ v) {
    var a = box[id] || (box[id] = { races: 0, hits: 0, inv: 0, pay: 0 });
    a.races++;
    a.hits += v[2] ? 1 : 0;
    a.inv += +v[0] || 0;
    a.pay += +v[1] || 0;
  };
  (Array.isArray(history) ? history : []).forEach(function (h) {
    // 2026-12-15: 本日の結果の出たレースのうち、組が無かった理由（選ぶ前・更新前に残した予想 / オッズが無かった）
    if (h && h.date === today && h.actual && h.actual.length) {
      why.n++;
      if (!h.lab_bets && !h.lab_skip) why.before++;
      else if (Array.isArray(h.lab_skip) && h.lab_skip.length) why.noOdds++;
    }
    if (!h || !h.lab_res || !h.actual || !h.actual.length) return;
    var any = false;
    Object.keys(h.lab_res).forEach(function (id) {
      var v = h.lab_res[id];
      if (!Array.isArray(v)) return;
      if (order.indexOf(id) < 0) order.push(id);
      add(all, id, v);
      if (h.date === today) add(day, id, v);
      any = true;
    });
    if (any) days[h.date] = 1;
  });
  if (!order.length && !hasSel) return '';
  var label = function (/** @type {string} */ id) {
    var t = typeof labStrategyLabel === 'function' ? labStrategyLabel(id) : id;
    return typeof escText === 'function' ? escText(t) : String(t).replace(/[&<>"\']/g, '');
  };
  var rateCls = function (/** @type {number} */ r) {
    return typeof _rateColor === 'function' ? _rateColor(r) : '';
  };
  var table = function (/** @type {any} */ box) {
    var ids = order.filter(function (id) {
      return box[id];
    });
    var t =
      '<table class="recovery-table"><thead><tr><th>買い方</th><th>的中</th><th>投資</th><th>回収</th><th>回収率</th></tr></thead><tbody>';
    var tot = { hits: 0, inv: 0, pay: 0 };
    ids.forEach(function (id) {
      var a = box[id];
      var r = a.inv > 0 ? Math.round((a.pay / a.inv) * 100) : 0;
      tot.hits += a.hits;
      tot.inv += a.inv;
      tot.pay += a.pay;
      t +=
        '<tr><td style="text-align:left"><b>' +
        label(id) +
        '</b><br><span style="font-size:11px;color:var(--text-dim)">' +
        a.races +
        'R</span></td><td>' +
        a.hits +
        ' (' +
        Math.round((a.hits / a.races) * 100) +
        '%)</td><td>¥' +
        a.inv.toLocaleString() +
        '</td><td>¥' +
        a.pay.toLocaleString() +
        '</td><td class="' +
        rateCls(r) +
        '">' +
        r +
        '%</td></tr>';
    });
    if (ids.length > 1) {
      var tr = tot.inv > 0 ? Math.round((tot.pay / tot.inv) * 100) : 0;
      t +=
        '<tr style="background:#F8F8F8;font-weight:700"><td>合計</td><td>' +
        tot.hits +
        '</td><td>¥' +
        tot.inv.toLocaleString() +
        '</td><td>¥' +
        tot.pay.toLocaleString() +
        '</td><td class="' +
        rateCls(tr) +
        '">' +
        tr +
        '%</td></tr>';
    }
    return t + '</tbody></table>';
  };
  var nDays = Object.keys(days).length;
  var h = '<div class="card p-overflow-hidden">';
  h += '<div class="card-header-row">🧪 本日 裏ページで選んだ買い方</div>';
  if (Object.keys(day).length) h += table(day);
  else
    h +=
      '<div style="font-size:12px;color:var(--text-dim);padding:8px">本日はまだ数えたレースがありません。選んだ後に予想を残したレースを、結果が出たら数えます。</div>';
  if (hasSel && (why.before || why.noOdds)) {
    var parts = [];
    if (why.before) parts.push('選ぶ前（またはアプリの更新前）に予想を残したレース ' + why.before);
    if (why.noOdds) parts.push('オッズが取れず、期待値・人気の買い方の組を出せなかったレース ' + why.noOdds);
    h +=
      '<div style="font-size:11px;color:var(--text-dim);padding:6px 8px">本日結果の出た ' +
      why.n +
      ' レースのうち、' +
      parts.join('、') +
      '。オッズを使う買い方は、締切の 10 分前より後に取ったオッズがある時だけ組が出ます（アプリを開いている間に取ります）。</div>';
  }
  if (nDays > 1 || (nDays === 1 && !days[today])) {
    h += '<div class="card-header-row" style="margin-top:8px">🧪 記録が残っている ' + nDays + ' 日分</div>';
    h += table(all);
  }
  h +=
    '<div style="font-size:11px;color:var(--text-dim);padding:6px 8px">上の券種別・合計とは別に数えています。的中率の分母は、その買い方で組があったレースの数。払戻は賭けた金額に比例。</div>';
  return h + '</div>';
}

globalThis.renderStats = renderStats;
globalThis._labStatsHtml = _labStatsHtml;
globalThis.renderStatsChart = renderStatsChart;
