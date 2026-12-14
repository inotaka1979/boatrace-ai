/* 裏ページ（lab.html）: 買い方ごとの的中率・回収率の比べ（2026-12-15）
 *
 * データは data/lab/bet_compare.json（scripts/bet_compare.py が作る）。マス（買い方 × 場 × 月 × レースの判定）ごとの
 * 合計を、画面で選んだ条件の分だけ足して出す。アプリの本体とは別のページ（ナビからは辿れない）。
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

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      labAggregate: labAggregate,
      labRoiCI: labRoiCI,
      labMonthly: labMonthly,
      labPicksValue: labPicksValue,
      STADIUMS: STADIUMS,
    };
  }
  if (typeof document === 'undefined') return;

  // ───────── 画面 ─────────
  var state = { data: null, pre: null, open: null, sel: [] };

  function loadSaved() {
    try {
      var v = JSON.parse(localStorage.getItem(PICKS_KEY) || 'null');
      return v && Array.isArray(v.ids) ? v : null;
    } catch (_) {
      return null;
    }
  }
  function labelOf(id) {
    var d = state.data;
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
      state.data.strategies.map(function (s) {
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
    d.months.forEach(function (m, i) {
      var a = el('option', null, fmtMonth(m));
      a.value = m;
      from.appendChild(a);
      var b = el('option', null, fmtMonth(m));
      b.value = m;
      to.appendChild(b);
      if (i === d.months.length - 1) b.selected = true;
    });
    var st = $('fStadium');
    d.stadiums.forEach(function (s) {
      var o = el('option', null, STADIUMS[s] || '場' + s);
      o.value = s;
      st.appendChild(o);
    });
    var g = $('fGroup');
    var seen = {};
    d.strategies.forEach(function (s) {
      if (seen[s.group]) return;
      seen[s.group] = 1;
      var o = el('option', null, s.group);
      o.value = s.group;
      g.appendChild(o);
    });
  }

  function render() {
    var d = state.data;
    var f = currentFilter();
    if (f.from > f.to) {
      var t = f.from;
      f.from = f.to;
      f.to = t;
    }
    var tot = labAggregate(d, f);
    var list = [];
    tot.forEach(function (t, j) {
      var s = d.strategies[j];
      if (f.group && s.group !== f.group) return;
      if (!(t.races > 0)) return;
      var ci = labRoiCI(t, d.stake);
      list.push({ j: j, s: s, t: t, ci: ci, hit: t.hits / t.races });
    });
    if (f.sort === 'roi')
      list.sort(function (a, b) {
        return b.ci.roi - a.ci.roi;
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
    renderTable(list);
    renderChart(list);
    if (state.open != null) renderDetail(state.open);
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
      if (x.s.odds) name.appendChild(el('div', 'tag', '締切後の確定オッズで選択（実際より良く出る）'));
      tr.appendChild(name);
      tr.appendChild(el('td', 'num', pct(x.hit)));
      var r = el('td', 'num roi');
      var big = el('div', x.ci.roi >= 1 ? 'plus' : x.ci.roi >= 0.85 ? 'mid' : 'minus', x.ci.roi.toFixed(3));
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
      var cls = x.ci.roi >= 1 ? 'bar plus' : 'bar';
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

  function start() {
    $('status').textContent = '読み込み中…';
    fetch('data/lab/bet_compare.json', { cache: 'no-cache' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (d) {
        state.data = d;
        $('status').textContent = '';
        $('meta').textContent =
          '期間 ' +
          d.from.slice(0, 4) +
          '/' +
          d.from.slice(4, 6) +
          '/' +
          d.from.slice(6) +
          '〜' +
          d.to.slice(0, 4) +
          '/' +
          d.to.slice(4, 6) +
          '/' +
          d.to.slice(6) +
          '・' +
          d.races.toLocaleString('ja-JP') +
          ' レース・作成 ' +
          d.generated;
        $('note').textContent = d.note || '';
        fillSelects(d);
        ['fFrom', 'fTo', 'fStadium', 'fGroup', 'fSort', 'ty_honmei', 'ty_middle', 'ty_ana'].forEach(function (id) {
          $(id).addEventListener('change', render);
        });
        $('tbody').addEventListener('click', onClick);
        $('tbody').addEventListener('change', onPickChange);
        var saved = loadSaved();
        if (saved) {
          state.sel = labPicksValue(
            saved.ids,
            String(saved.budget || ''),
            d.strategies.map(function (s) {
              return s.id;
            })
          ).ids;
          if (saved.budget > 0) $('pkBudget').value = String(saved.budget);
        }
        $('pkSave').addEventListener('click', savePicks);
        $('pkClear').addEventListener('click', clearPicks);
        renderPicks();
        $('chart').addEventListener('click', onClick);
        render();
        renderPreclose(d.preclose);
      })
      .catch(function (err) {
        $('status').textContent = 'データを読めませんでした（' + (err && err.message ? err.message : err) + '）';
      });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})(this);
