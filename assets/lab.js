/* 裏ページ（lab.html）: 買い方ごとの的中率・回収率の比べ（2026-12-15）
 *
 * データは data/lab/bet_compare.json（scripts/bet_compare.py が作る）。マス（買い方 × 場 × 月 × レースの判定）ごとの
 * 合計を、画面で選んだ条件の分だけ足して出す。アプリの本体とは別のページ（ナビからは辿れない）。
 * 2026-12-24: 「最近」の表を足した。データは data/lab/recent.json（scripts/lab_recent.mjs が毎日 1 日分ずつ足す）。
 *   見るデータは 3 つで、混ぜない: 最近（オッズを使わない買い方・全レース）/ 最近・締切前オッズ（全部の買い方・締切直前の
 *   オッズが残っているレースだけ）/ 過去（bet_compare.json。確定オッズ・2026-10-18 まで）。レースの少ない「最近」は、
 *   過去の回収率の順に並べ、過去との差が偶然のぶれを超えた時だけ、そう書く（labVerdict）。
 * 集計の関数（labAggregate・labRoiCI）は node からも読める（scripts/tests/test_lab_page.js）。
 */
(function (root) {
  'use strict';

  var STADIUMS = [
    '',
    '桐生',
    '戸田',
    '江戸川',
    '平和島',
    '多摩川',
    '浜名湖',
    '蒲郡',
    '常滑',
    '津',
    '三国',
    'びわこ',
    '住之江',
    '尼崎',
    '鳴門',
    '丸亀',
    '児島',
    '宮島',
    '徳山',
    '下関',
    '若松',
    '芦屋',
    '福岡',
    '唐津',
    '大村',
  ];
  var TYPE_LABEL = { honmei: '本命', middle: '混戦', ana: '穴' };

  /**
   * 条件に合うマスを足して、買い方ごとの合計を返す。
   * @param {Object} data - bet_compare.json
   * @param {{from?:string, to?:string, stadium?:number, types?:Array<string>}} f - 月は 'YYYYMM'。stadium 0 / 無し = 全場
   * @returns {Array<{id:string, races:number, pts:number, hits:number, pay:number, pay2:number, pts2:number, paypts:number}>}
   *   pay2 = Σ(レースの払戻)²、pts2 = Σ(レースの点数)²、paypts = Σ払戻×点数（回収率の幅の目安に使う）
   */
  function labAggregate(data, f) {
    var S = data.strategies.length;
    var tot = [];
    for (var j = 0; j < S; j++) {
      tot.push({ id: data.strategies[j].id, races: 0, pts: 0, hits: 0, pay: 0, pay2: 0, pts2: 0, paypts: 0 });
    }
    var types = f && f.types && f.types.length ? f.types : null;
    for (var i = 0; i < data.rows.length; i++) {
      var row = data.rows[i];
      var sid = data.stadiums[row[0]];
      var mon = data.months[row[1]];
      var typ = data.types[row[2]];
      if (f && f.stadium && sid !== f.stadium) continue;
      if (f && f.from && mon < f.from) continue;
      if (f && f.to && mon > f.to) continue;
      if (types && types.indexOf(typ) < 0) continue;
      for (var k = 0; k < S; k++) {
        // [買ったレース, 点数, 的中レース, 払戻, 払戻²÷1万(, 点数², 払戻×点数)]。後ろ 2 つが無い = 1 レースの点数が決まっている
        var c = row[3][k];
        var t = tot[k];
        t.races += c[0];
        t.pts += c[1];
        t.hits += c[2];
        t.pay += c[3];
        t.pay2 += c[4] * 1e4;
        if (c.length > 5) {
          t.pts2 += c[5];
          t.paypts += c[6];
        } else if (c[0] > 0) {
          var per = c[1] / c[0];
          t.pts2 += per * c[1];
          t.paypts += per * c[3];
        }
      }
    }
    return tot;
  }

  /**
   * 回収率と、その 95% の幅の目安（レースごとの払戻のばらつきから。同じ日のレースのつながりは見ていない）。
   * @param {{races:number, pts:number, pay:number, pay2:number, pts2:number, paypts:number}} t
   * @param {number} stake - 1 点の金額（円）
   */
  function labRoiCI(t, stake) {
    if (!(t.pts > 0)) return null;
    var st = stake || 100;
    var S = t.pts * st;
    var r = t.pay / S;
    // Σ(払戻 − r × 賭け金)² = Σ払戻² − 2r Σ払戻×賭け金 + r² Σ賭け金²
    var ss = t.pay2 - 2 * r * st * t.paypts + r * r * st * st * t.pts2;
    var n = t.races;
    var se = n > 1 && ss > 0 ? Math.sqrt((ss * n) / (n - 1)) / S : 0;
    return { roi: r, lo: r - 1.96 * se, hi: r + 1.96 * se };
  }

  /** 月ごとの回収率（詳しく見る時の推移）。条件の期間は無視して、全部の月を返す。 */
  function labMonthly(data, f, strategyIndex) {
    var out = [];
    for (var m = 0; m < data.months.length; m++) out.push({ month: data.months[m], pts: 0, pay: 0, hits: 0, races: 0 });
    var types = f && f.types && f.types.length ? f.types : null;
    for (var i = 0; i < data.rows.length; i++) {
      var row = data.rows[i];
      if (f && f.stadium && data.stadiums[row[0]] !== f.stadium) continue;
      if (types && types.indexOf(data.types[row[2]]) < 0) continue;
      var c = row[3][strategyIndex];
      var o = out[row[1]];
      o.races += c[0];
      o.pts += c[1];
      o.hits += c[2];
      o.pay += c[3];
    }
    return out;
  }

  // 2026-12-15: 選んだ買い方を、アプリのレース詳細に出す（同じオリジンの localStorage。src/reporting/lab_picks.js が読む）
  var PICKS_KEY = 'boatrace_lab_picks';

  /** 保存する形に整える。ids は data の買い方にあるものだけ、予算は 100 円単位（0 = 決めない）。 */
  function labPicksValue(ids, budgetText, validIds) {
    var ok = (ids || []).filter(function (id, i, a) {
      return validIds.indexOf(id) >= 0 && a.indexOf(id) === i;
    });
    var b = Math.floor((parseInt(String(budgetText || '').replace(/[^0-9]/g, ''), 10) || 0) / 100) * 100;
    return { ids: ok, budget: Math.min(Math.max(b, 0), 1000000), ts: Date.now() };
  }

  /**
   * 最近の回収率を、過去の回収率と比べて言えること。
   *   few  = 当たりが 30 レースに満たない（幅の目安も当てにならない）
   *   same = 差が標準誤差の 3 倍以内 / high・low = それを超えた（買い方が 40 通りほど並ぶので、2 倍では偶然が毎回混ざる）
   *   none = 比べる過去が無い（オッズを使う買い方。過去の表は確定オッズなので並べない）
   */
  function labVerdict(t, ci, past) {
    if (!ci || t.hits < 30) return 'few';
    if (past == null) return 'none';
    var se = (ci.hi - ci.roi) / 1.96;
    return Math.abs(ci.roi - past) <= 3 * se ? 'same' : ci.roi > past ? 'high' : 'low';
  }

  function labYmdJst(ms) {
    return new Date(ms + 9 * 3600000).toISOString().slice(0, 10).replace(/-/g, '');
  }
  function labDayDiff(a, b) {
    var t = function (s) {
      return Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8));
    };
    return Math.round((t(b) - t(a)) / 86400000);
  }
  function md(ymd) {
    return +ymd.slice(4, 6) + '/' + +ymd.slice(6, 8);
  }

  /** recent.json → 表 1 つぶんのデータ（bet_compare.json と同じ形）。which = 'all' | 'pre'。数えた日が無ければ from・to は null */
  function labRecentView(rec, which) {
    var t = rec[which];
    var days = rec.days.filter(function (d) {
      return !d.skip && (which === 'all' ? d.n : d.o) > 0;
    });
    return {
      strategies: t.strategies,
      types: rec.types,
      stadiums: rec.stadiums,
      stake: rec.stake,
      months: t.months,
      rows: t.rows,
      races: t.races,
      from: days.length ? days[0].d : null,
      to: days.length ? days[days.length - 1].d : null,
    };
  }

  var WAIT_TEXT = {
    results: '結果か展示がまだそろっていない',
    programs: '出走表がまだ取れない',
    form: '予想に使う集計がまだ無い',
  };
  var SKIP_TEXT = {
    fit: '予想を作るのに使った日なので数えない',
    nodata: '結果が取れなかったので数えない',
    form: '予想に使う集計が無かったので数えない',
  };
  var ODDS_TEXT = { none: '控えが無い', error: '読めなかった（やり直す）', old: '控えが残っていない' };

  /**
   * 足した日の一覧（新しい順に n 日）。{d, races, odds}。足せなかった日・待っている日は、理由を文で。
   * 控えは 14 日で消えるので、それより前の error は「読めなかった」（もうやり直せない）。
   */
  function labDayRows(rec, n, today) {
    var out = rec.days.map(function (x) {
      if (x.skip) return { d: x.d, races: SKIP_TEXT[x.skip] || '数えない', odds: '—' };
      var odds = x.os === 'ok' ? x.o + ' レース' : ODDS_TEXT[x.os] || '—';
      if (x.os === 'error' && labDayDiff(x.d, today) >= 14) odds = '読めなかった';
      return { d: x.d, races: x.n + ' / ' + x.np + ' レース' + (x.nc ? '（中止 ' + x.nc + '）' : ''), odds: odds };
    });
    (rec.pending || []).forEach(function (x) {
      out.push({ d: x.d, races: 'まだ足せない（' + (WAIT_TEXT[x.why] || x.why) + '）', odds: '—' });
    });
    out.sort(function (a, b) {
      return a.d < b.d ? 1 : -1;
    });
    return out.slice(0, n);
  }

  /** 更新が止まっていそうなら、その文。1 日 1 回・前の日までなので、最後の日が 3 日以上前なら止まっている */
  function labStaleText(rec, today) {
    var last = rec.days.length ? rec.days[rec.days.length - 1].d : null;
    if (!last) return 'まだ 1 日も足せていません。';
    return labDayDiff(last, today) >= 3 ? md(last) + ' の後の分を足せていません（自動の更新が止まっているかもしれません）。' : '';
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      labVerdict: labVerdict,
      labYmdJst: labYmdJst,
      labRecentView: labRecentView,
      labDayRows: labDayRows,
      labStaleText: labStaleText,
      labAggregate: labAggregate,
      labRoiCI: labRoiCI,
      labMonthly: labMonthly,
      labPicksValue: labPicksValue,
      STADIUMS: STADIUMS,
    };
  }
  if (typeof document === 'undefined') return;

  // ───────── 画面 ─────────
  // base = 過去の表（買い方の名前の一覧にも使う）。view = 見ているデータ、data = その表
  var state = { data: null, base: null, rec: null, views: {}, view: null, open: null, sel: [] };

  function loadSaved() {
    try {
      var v = JSON.parse(localStorage.getItem(PICKS_KEY) || 'null');
      return v && Array.isArray(v.ids) ? v : null;
    } catch (_) {
      return null;
    }
  }
  // 選べる買い方の全部（「最近」の表はオッズを使う買い方を持たないので、見ている表からは作らない）
  function allStrategies() {
    return (state.base || state.views.pre).strategies;
  }
  function labelOf(id) {
    var d = { strategies: allStrategies() };
    for (var i = 0; i < d.strategies.length; i++) if (d.strategies[i].id === id) return d.strategies[i].label;
    return id;
  }
  function renderPicks(msg) {
    var saved = loadSaved();
    var n = state.sel.length;
    $('pkCount').textContent = n
      ? n + ' 通りを選んでいます: ' + state.sel.map(labelOf).join('、')
      : 'まだ選んでいません（表の左の □ で選びます）';
    var cur =
      saved && saved.ids.length
        ? '予想に出しているもの: ' +
          saved.ids.length +
          ' 通り' +
          (saved.budget > 0 ? '・予算 ' + yen(saved.budget) + '（1 レース）' : '・予算なし（1 点 100 円）')
        : '予想にはまだ出していません';
    $('pkSaved').textContent = (msg ? msg + ' ' : '') + cur;
  }
  function onPickChange(e) {
    var t = e.target;
    if (!t || t.type !== 'checkbox' || !t.getAttribute('data-id')) return;
    var id = t.getAttribute('data-id');
    var i = state.sel.indexOf(id);
    if (t.checked && i < 0) state.sel.push(id);
    if (!t.checked && i >= 0) state.sel.splice(i, 1);
    renderPicks();
  }
  function savePicks() {
    var v = labPicksValue(
      state.sel,
      $('pkBudget').value,
      allStrategies().map(function (s) {
        return s.id;
      })
    );
    if (!v.ids.length) {
      renderPicks('買い方を 1 つ以上選んでください。');
      return;
    }
    try {
      localStorage.setItem(PICKS_KEY, JSON.stringify(v));
      $('pkBudget').value = v.budget ? String(v.budget) : '';
      renderPicks('予想に追加しました。');
    } catch (err) {
      renderPicks('保存できませんでした（' + (err && err.message ? err.message : err) + '）。');
    }
  }
  function clearPicks() {
    try {
      localStorage.removeItem(PICKS_KEY);
    } catch (_) {}
    state.sel = [];
    $('pkBudget').value = '';
    render();
    renderPicks('予想から外しました。');
  }

  function $(id) {
    return document.getElementById(id);
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = String(text);
    return e;
  }
  function pct(x) {
    return (100 * x).toFixed(1) + '%';
  }
  function fmtMonth(m) {
    return m.slice(0, 4) + '年' + String(+m.slice(4, 6)) + '月';
  }
  function yen(x) {
    return Math.round(x).toLocaleString('ja-JP') + '円';
  }
  var SVGNS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs) {
    var e = document.createElementNS(SVGNS, tag);
    for (var k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) e.setAttribute(k, String(attrs[k]));
    return e;
  }

  function currentFilter() {
    var types = [];
    ['honmei', 'middle', 'ana'].forEach(function (t) {
      if ($('ty_' + t).checked) types.push(t);
    });
    return {
      from: $('fFrom').value,
      to: $('fTo').value,
      stadium: +$('fStadium').value || 0,
      types: types.length === 3 ? null : types,
      group: $('fGroup').value,
      sort: $('fSort').value,
    };
  }

  function fillSelects(d) {
    var from = $('fFrom'),
      to = $('fTo');
    from.textContent = '';
    to.textContent = '';
    d.months.forEach(function (m, i) {
      var a = el('option', null, fmtMonth(m));
      a.value = m;
      from.appendChild(a);
      var b = el('option', null, fmtMonth(m));
      b.value = m;
      to.appendChild(b);
      if (i === d.months.length - 1) b.selected = true;
    });
    // 場・券種の選びは、データを切り替えても残す
    var st = $('fStadium'),
      stSel = st.value;
    st.textContent = '';
    var allSt = el('option', null, '全場');
    allSt.value = '0';
    st.appendChild(allSt);
    d.stadiums.forEach(function (s) {
      var o = el('option', null, STADIUMS[s] || '場' + s);
      o.value = s;
      st.appendChild(o);
    });
    st.value = stSel || '0';
    var g = $('fGroup'),
      gSel = g.value;
    g.textContent = '';
    var allG = el('option', null, '全部');
    allG.value = '';
    g.appendChild(allG);
    var seen = {};
    d.strategies.forEach(function (s) {
      if (seen[s.group]) return;
      seen[s.group] = 1;
      var o = el('option', null, s.group);
      o.value = s.group;
      g.appendChild(o);
    });
    g.value = gSel || '';
    // 並び。「過去の回収率」は最近の表だけ
    var so = $('fSort');
    so.textContent = '';
    [
      ['past', '過去の回収率の高い順'],
      ['roi', '回収率の高い順'],
      ['hit', '的中率の高い順'],
      ['order', '券種の順'],
    ].forEach(function (x) {
      if (x[0] === 'past' && (state.view === 'past' || !state.base)) return;
      var o = el('option', null, x[1]);
      o.value = x[0];
      so.appendChild(o);
    });
    so.value = state.view === 'past' ? 'roi' : state.view === 'recent' && state.base ? 'past' : 'order';
  }

  // 過去の表の回収率（同じ場・同じ判定・全期間）。オッズを使う買い方は確定オッズなので入れない
  function pastRoi(f) {
    var out = {};
    if (state.view === 'past' || !state.base) return out;
    labAggregate(state.base, { stadium: f.stadium, types: f.types }).forEach(function (t, j) {
      var s = state.base.strategies[j];
      if (!s.odds && t.pts > 0) out[s.id] = t.pay / (t.pts * state.base.stake);
    });
    return out;
  }

  function render() {
    var d = state.data;
    if (!d.months.length) {
      // まだ 1 レースも無い表
      $('summary').textContent = '';
      renderTable([]);
      renderChart([]);
      renderViewNote([], 0);
      return;
    }
    var f = currentFilter();
    if (f.from > f.to) {
      var t = f.from;
      f.from = f.to;
      f.to = t;
    }
    var tot = labAggregate(d, f);
    var past = pastRoi(f);
    var list = [];
    tot.forEach(function (t, j) {
      var s = d.strategies[j];
      if (f.group && s.group !== f.group) return;
      if (!(t.races > 0)) return;
      var ci = labRoiCI(t, d.stake);
      var p = past[s.id] == null ? null : past[s.id];
      list.push({ j: j, s: s, t: t, ci: ci, hit: t.hits / t.races, past: p });
    });
    if (f.sort === 'roi')
      list.sort(function (a, b) {
        return b.ci.roi - a.ci.roi;
      });
    else if (f.sort === 'past')
      list.sort(function (a, b) {
        return (b.past == null ? -1 : b.past) - (a.past == null ? -1 : a.past) || a.j - b.j;
      });
    else if (f.sort === 'hit')
      list.sort(function (a, b) {
        return b.hit - a.hit;
      });
    var races = list.length
      ? Math.max.apply(
          null,
          list.map(function (x) {
            return x.t.races;
          })
        )
      : 0;
    $('summary').textContent =
      (f.stadium ? STADIUMS[f.stadium] : '全場') +
      '・' +
      fmtMonth(f.from) +
      '〜' +
      fmtMonth(f.to) +
      (f.types
        ? '・' +
          f.types
            .map(function (x) {
              return TYPE_LABEL[x];
            })
            .join('と') +
          'のレース'
        : '') +
      '・' +
      races.toLocaleString('ja-JP') +
      ' レース';
    renderViewNote(tot, races);
    renderTable(list);
    renderChart(list);
    if (state.open != null) renderDetail(state.open);
  }

  // 「最近」の表の読み方。いちばん当たりやすい単勝◎でも、どのくらいぶれるかを数字で書く
  function renderViewNote(tot, races) {
    var text = '';
    if (state.view !== 'past' && races > 0) {
      var ci = labRoiCI(tot[0], state.data.stake);
      if (ci)
        text =
          'まだ ' +
          races.toLocaleString('ja-JP') +
          ' レースなので、' +
          state.data.strategies[0].label +
          'でも回収率は ±' +
          (ci.hi - ci.roi).toFixed(2) +
          ' ほどぶれます。配当の大きい買い方はもっとぶれます。' +
          (state.view === 'recent' && state.base ? '買い方の良し悪しは「過去」の表で決めてください。' : '');
    } else if (state.view === 'pre' && !state.data.races) {
      text = '締切前のオッズを残せたレースが、まだありません。下の「足した日」に理由が出ます。';
    }
    $('viewNote').textContent = text;
  }

  // 回収率の色。最近の表では、幅の下が 1 以上の時だけ緑（1 を超えただけでは偶然かもしれない）
  function roiClass(x) {
    if (state.view === 'past') return x.ci.roi >= 1 ? 'plus' : x.ci.roi >= 0.85 ? 'mid' : 'minus';
    if (x.t.hits < 30) return 'few';
    return x.ci.lo >= 1 ? 'plus' : x.ci.roi >= 0.85 ? 'mid' : 'minus';
  }
  function verdictText(x) {
    var v = labVerdict(x.t, x.ci, x.past);
    if (v === 'few') return '当たり ' + x.t.hits + ' 回。まだ比べられない';
    if (v === 'none') return '';
    return '過去 ' + x.past.toFixed(3) + { same: '・差は偶然の範囲', high: '・過去より高い', low: '・過去より低い' }[v];
  }

  function renderTable(list) {
    var tb = $('tbody');
    tb.textContent = '';
    list.forEach(function (x) {
      var tr = el('tr', 'row');
      tr.setAttribute('data-j', x.j);
      if (state.open === x.j) tr.className += ' sel';
      var name = el('td', 'name');
      var lab = el('label', 'pick');
      var cb = el('input');
      cb.type = 'checkbox';
      cb.setAttribute('data-id', x.s.id);
      cb.setAttribute('aria-label', x.s.label + ' を予想に出す');
      cb.checked = state.sel.indexOf(x.s.id) >= 0;
      lab.appendChild(cb);
      lab.appendChild(el('span', null, x.s.label));
      name.appendChild(lab);
      if (x.s.odds)
        name.appendChild(
          el(
            'div',
            'tag',
            state.view === 'past' ? '締切後の確定オッズで選択（実際より良く出る）' : '締切 1〜5 分前のオッズで選択'
          )
        );
      if (state.view !== 'past') {
        var vt = verdictText(x);
        if (vt) name.appendChild(el('div', 'ci', vt));
      }
      tr.appendChild(name);
      tr.appendChild(el('td', 'num', pct(x.hit)));
      var r = el('td', 'num roi');
      var big = el('div', roiClass(x), x.ci.roi.toFixed(3));
      r.appendChild(big);
      r.appendChild(el('div', 'ci', x.ci.lo.toFixed(2) + '〜' + x.ci.hi.toFixed(2)));
      tr.appendChild(r);
      tr.appendChild(el('td', 'num', x.s.budget ? x.s.budget + '円' : (x.t.pts / x.t.races).toFixed(1)));
      tb.appendChild(tr);
    });
  }

  function renderChart(list) {
    var box = $('chart');
    box.textContent = '';
    if (!list.length) return;
    var rowH = 22,
      left = 8,
      W = 360,
      H = list.length * rowH + 28;
    var maxV = 1.2;
    list.forEach(function (x) {
      maxV = Math.max(maxV, x.ci.hi);
    });
    maxV = Math.min(Math.ceil(maxV * 10) / 10, 3);
    var sx = function (v) {
      return left + (Math.max(0, Math.min(v, maxV)) / maxV) * (W - left - 8);
    };
    var g = svg('svg', {
      viewBox: '0 0 ' + W + ' ' + H,
      width: '100%',
      role: 'img',
      'aria-label': '買い方ごとの回収率',
    });
    [0.75, 1].forEach(function (v) {
      g.appendChild(svg('line', { x1: sx(v), x2: sx(v), y1: 4, y2: H - 20, class: v === 1 ? 'ref1' : 'ref' }));
      var tx = svg('text', { x: sx(v), y: H - 6, class: 'axis', 'text-anchor': 'middle' });
      tx.textContent = v === 1 ? '1.0（損得なし）' : '0.75';
      g.appendChild(tx);
    });
    list.forEach(function (x, i) {
      var y = 6 + i * rowH;
      var cls = roiClass(x) === 'plus' ? 'bar plus' : 'bar';
      if (state.open === x.j) cls += ' sel';
      var b = svg('rect', {
        x: left,
        y: y,
        width: Math.max(1, sx(x.ci.roi) - left),
        height: rowH - 8,
        rx: 2,
        class: cls,
        'data-j': x.j,
      });
      g.appendChild(b);
      g.appendChild(
        svg('line', { x1: sx(x.ci.lo), x2: sx(x.ci.hi), y1: y + (rowH - 8) / 2, y2: y + (rowH - 8) / 2, class: 'err' })
      );
      var t = svg('text', { x: left + 4, y: y + rowH - 12, class: 'blabel' });
      t.textContent = x.s.label.replace('（比較用）', '').replace('（アプリの既定）', '') + '  ' + x.ci.roi.toFixed(2);
      g.appendChild(t);
    });
    box.appendChild(g);
  }

  function renderDetail(j) {
    var d = state.data;
    var s = d.strategies[j];
    var f = currentFilter();
    var box = $('detail');
    box.textContent = '';
    box.hidden = false;
    box.appendChild(el('h3', null, s.label));
    var tot = labAggregate(d, f)[j];
    var ci = labRoiCI(tot, d.stake);
    var dl = el('dl', 'facts');
    var add = function (k, v) {
      dl.appendChild(el('dt', null, k));
      dl.appendChild(el('dd', null, v));
    };
    if (tot.races) {
      add(
        '買ったレース',
        tot.races.toLocaleString('ja-JP') +
          (s.budget
            ? ' レース（1 レース ' + yen(s.budget) + '。最低 100 円 + 残りを確率に比例）'
            : ' レース（' + tot.pts.toLocaleString('ja-JP') + ' 点）')
      );
      add('的中', tot.hits.toLocaleString('ja-JP') + ' レース（' + pct(tot.hits / tot.races) + '）');
      add('賭け金と払戻', yen(tot.pts * d.stake) + ' → ' + yen(tot.pay));
      add('収支', (tot.pay - tot.pts * d.stake >= 0 ? '+' : '') + yen(tot.pay - tot.pts * d.stake));
      add('的中した時の平均払戻', tot.hits ? yen(tot.pay / tot.hits) : '—');
      add('回収率', ci.roi.toFixed(3) + '（95% の目安 ' + ci.lo.toFixed(3) + '〜' + ci.hi.toFixed(3) + '）');
    }
    var ov = (d.overall || [])[j];
    if (ov) {
      add('全場・全期間の最大連敗', ov.maxLose + ' レース');
      if (ov.roiCI)
        add('全場・全期間の回収率の幅（日ごとに選び直し）', ov.roiCI[0].toFixed(3) + '〜' + ov.roiCI[1].toFixed(3));
    }
    box.appendChild(dl);
    box.appendChild(el('div', 'sub', '月ごとの回収率（場とレースの判定は上の条件。期間は全部）'));
    var mon = labMonthly(d, f, j);
    var W = 360,
      H = 150,
      L = 30,
      B = 20;
    var vals = mon.map(function (m) {
      return m.pts ? m.pay / (m.pts * d.stake) : null;
    });
    var mx = 1.2;
    vals.forEach(function (v) {
      if (v != null) mx = Math.max(mx, v);
    });
    mx = Math.min(Math.ceil(mx * 5) / 5, 4);
    var sx = function (i) {
      return L + (i / Math.max(1, mon.length - 1)) * (W - L - 6);
    };
    var sy = function (v) {
      return 6 + (1 - Math.min(v, mx) / mx) * (H - B - 6);
    };
    var g = svg('svg', { viewBox: '0 0 ' + W + ' ' + H, width: '100%', role: 'img', 'aria-label': '月ごとの回収率' });
    [0.5, 1].forEach(function (v) {
      g.appendChild(svg('line', { x1: L, x2: W - 6, y1: sy(v), y2: sy(v), class: v === 1 ? 'ref1' : 'ref' }));
      var t = svg('text', { x: L - 4, y: sy(v) + 4, class: 'axis', 'text-anchor': 'end' });
      t.textContent = v.toFixed(1);
      g.appendChild(t);
    });
    var dpath = '';
    vals.forEach(function (v, i) {
      if (v == null) return;
      dpath += (dpath ? ' L' : 'M') + sx(i).toFixed(1) + ' ' + sy(v).toFixed(1);
    });
    g.appendChild(svg('path', { d: dpath, class: 'line' }));
    vals.forEach(function (v, i) {
      if (v == null) return;
      var c = svg('circle', { cx: sx(i), cy: sy(v), r: 2.5, class: v >= 1 ? 'dot plus' : 'dot' });
      var tt = svg('title', {});
      tt.textContent = fmtMonth(mon[i].month) + ' ' + v.toFixed(3) + '（' + mon[i].races + ' レース）';
      c.appendChild(tt);
      g.appendChild(c);
    });
    [0, Math.floor((mon.length - 1) / 2), mon.length - 1].forEach(function (i) {
      var t = svg('text', {
        x: sx(i),
        y: H - 4,
        class: 'axis',
        'text-anchor': i === 0 ? 'start' : i === mon.length - 1 ? 'end' : 'middle',
      });
      t.textContent = mon[i].month.slice(2, 4) + '/' + mon[i].month.slice(4, 6);
      g.appendChild(t);
    });
    box.appendChild(g);
    var plus = vals.filter(function (v) {
      return v != null && v >= 1;
    }).length;
    var all = vals.filter(function (v) {
      return v != null;
    }).length;
    box.appendChild(el('div', 'sub', '回収率が 1 を超えた月: ' + plus + ' / ' + all + ' か月'));
  }

  function renderPreclose(p) {
    var box = $('preclose');
    if (!p || !p.rows || !p.rows.length) return;
    box.hidden = false;
    $('preNote').textContent = p.note || '';
    var tb = $('preBody');
    p.rows.forEach(function (r) {
      var tr = el('tr');
      tr.appendChild(el('td', 'name', r.label));
      tr.appendChild(el('td', 'num', r.races.toLocaleString('ja-JP')));
      tr.appendChild(el('td', 'num', pct(r.hitRate)));
      var c = el('td', 'num');
      c.appendChild(el('div', r.roi >= 1 ? 'plus' : 'minus', r.roi.toFixed(3)));
      if (r.ci) c.appendChild(el('div', 'ci', r.ci[0].toFixed(2) + '〜' + r.ci[1].toFixed(2)));
      tr.appendChild(c);
      tb.appendChild(tr);
    });
  }

  function onClick(e) {
    var t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'LABEL' || (t.parentNode && t.parentNode.tagName === 'LABEL')))
      return;
    while (t && t !== document && !(t.getAttribute && t.getAttribute('data-j') != null)) t = t.parentNode;
    if (!t || t === document) return;
    var j = +t.getAttribute('data-j');
    state.open = state.open === j ? null : j;
    if (state.open == null) $('detail').hidden = true;
    render();
    if (state.open != null) $('detail').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function renderDays() {
    var box = $('days');
    box.hidden = state.view === 'past' || !state.rec;
    if (box.hidden) return;
    var tb = $('daysBody');
    tb.textContent = '';
    labDayRows(state.rec, 14, labYmdJst(Date.now())).forEach(function (x) {
      var tr = el('tr');
      tr.appendChild(el('td', 'name', md(x.d)));
      tr.appendChild(el('td', 'num', x.races));
      tr.appendChild(el('td', 'num', x.odds));
      tb.appendChild(tr);
    });
  }

  function ymdSlash(s) {
    return s.slice(0, 4) + '/' + s.slice(4, 6) + '/' + s.slice(6);
  }

  /** 見るデータを切り替える。v = 'recent' | 'pre' | 'past' */
  function setView(v) {
    var d = state.views[v];
    if (!d) return;
    state.view = v;
    state.data = d;
    state.open = null;
    $('detail').hidden = true;
    ['recent', 'pre', 'past'].forEach(function (k) {
      var b = $('views').querySelector('[data-view="' + k + '"]');
      b.setAttribute('aria-pressed', k === v ? 'true' : 'false');
      b.disabled = !state.views[k];
    });
    $('meta').textContent = d.from
      ? '期間 ' +
        ymdSlash(d.from) +
        '〜' +
        ymdSlash(d.to) +
        '・' +
        d.races.toLocaleString('ja-JP') +
        ' レース' +
        (v === 'past' ? '・作成 ' + d.generated : '')
      : '数えたレースはまだありません';
    var warn = v !== 'past' && state.rec ? labStaleText(state.rec, labYmdJst(Date.now())) : '';
    if (state.loadErr) warn = state.loadErr + warn;
    $('viewWarn').textContent = warn;
    $('viewWarn').hidden = !warn;
    $('note').textContent = v === 'past' ? d.note || '' : '';
    fillSelects(d);
    render();
    renderDays();
    $('preclose').hidden = v !== 'past' || !(d.preclose && d.preclose.rows && d.preclose.rows.length);
  }

  function getJson(url) {
    return fetch(url, { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }
  // 片方が読めなくても、もう片方は出す
  function settle(p) {
    return p.then(
      function (v) {
        return { v: v };
      },
      function (e) {
        return { e: (e && e.message) || String(e) };
      }
    );
  }

  function start() {
    $('status').textContent = '読み込み中…';
    Promise.all([settle(getJson('data/lab/bet_compare.json')), settle(getJson('data/lab/recent.json'))])
      .then(function (got) {
        var base = got[0].v,
          rec = got[1].v;
        if (!base && !rec) throw new Error(got[0].e);
        state.base = base || null;
        state.rec = rec || null;
        state.loadErr = !rec
          ? '最近の表のデータを読めませんでした（' + got[1].e + '）。'
          : !base
            ? '過去の表のデータを読めませんでした（' + got[0].e + '）。'
            : '';
        if (base) state.views.past = base;
        if (rec) {
          state.views.recent = labRecentView(rec, 'all');
          state.views.pre = labRecentView(rec, 'pre');
        }
        ['recent', 'pre', 'past'].forEach(function (k) {
          var d = state.views[k];
          $('vSub_' + k).textContent = !d ? '読めません' : d.to ? '〜' + md(d.to) + '・' + d.races.toLocaleString('ja-JP') + 'R' : 'まだ 0R';
        });
        $('status').textContent = '';
        ['fFrom', 'fTo', 'fStadium', 'fGroup', 'fSort', 'ty_honmei', 'ty_middle', 'ty_ana'].forEach(function (id) {
          $(id).addEventListener('change', render);
        });
        $('views').addEventListener('click', function (e) {
          var t = e.target;
          while (t && t !== e.currentTarget && !(t.getAttribute && t.getAttribute('data-view'))) t = t.parentNode;
          if (t && t !== e.currentTarget) setView(t.getAttribute('data-view'));
        });
        $('tbody').addEventListener('click', onClick);
        $('tbody').addEventListener('change', onPickChange);
        var saved = loadSaved();
        if (saved) {
          state.sel = labPicksValue(
            saved.ids,
            String(saved.budget || ''),
            allStrategies().map(function (s) {
              return s.id;
            })
          ).ids;
          if (saved.budget > 0) $('pkBudget').value = String(saved.budget);
        }
        $('pkSave').addEventListener('click', savePicks);
        $('pkClear').addEventListener('click', clearPicks);
        renderPicks();
        $('chart').addEventListener('click', onClick);
        if (base) renderPreclose(base.preclose);
        setView(rec && rec.all.races > 0 ? 'recent' : base ? 'past' : 'recent');
      })
      .catch(function (err) {
        $('status').textContent = 'データを読めませんでした（' + (err && err.message ? err.message : err) + '）';
      });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})(this);
