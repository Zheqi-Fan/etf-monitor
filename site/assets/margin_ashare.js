/* 全市场两融页 · 由 fetch_margin_ashare.py 生成的 margin_ashare_data.js 驱动 */
(function () {
  const D = window.MARGIN_ASHARE;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));

  const RED = '#c7000b', GREEN = '#0d7a63', BLUE = '#000066', GOLD = '#a8890a';
  // 指数是双轴里的"背景"序列，用中性灰而不是蓝：
  // 融资余额是深 navy(#000066)，雾蓝与它同色系、明度也接近（L 0.0096 vs 0.1634），
  // 叠在余额的面积填充上分不清。改中性灰后靠"饱和度差"区分，一眼可辨。
  const IDX = '#6b7280';   // 对白底 4.83:1
  const text = { color: '#69707f', fontSize: 11, fontFamily: '-apple-system,PingFang SC,sans-serif' };
  const tipBase = {
    trigger: 'axis', backgroundColor: 'rgba(0,0,45,.95)', borderWidth: 0,
    textStyle: { color: '#e9ecf5', fontSize: 12 }
  };
  const tipRow = (n, t, c) => `<div style="display:flex;justify-content:space-between;gap:22px">`
    + `<span style="color:#b9bfd6">${n}</span>`
    + `<b style="font-family:monospace;color:${c || '#e9ecf5'}">${t}</b></div>`;

  function num(v, d = 2, sign = true) {
    if (v === null || v === undefined || Number.isNaN(v)) return '—';
    const s = Math.abs(v).toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
    return (sign ? (v > 0 ? '+' : v < 0 ? '−' : '') : (v < 0 ? '−' : '')) + s;
  }
  const lastVal = a => { for (let i = a.length - 1; i >= 0; i--) if (a[i] !== null && a[i] !== undefined) return a[i]; return null; };
  const pctile = (arr, v) => {
    const a = (arr || []).filter(x => x !== null && x !== undefined);
    if (!a.length || v === null || v === undefined) return null;
    return Math.round(a.filter(x => x < v).length / a.length * 100);
  };

  if (!D) {
    $$('.mm-empty').forEach(e => { e.hidden = false; });
    return;
  }

  const dates = D.dates || [];
  const N = dates.length;
  const M = D.meta || {};
  const I = D.index || {}, R = D.rz || {}, R2 = D.ratio || {};

  /* ---------------- 头部 ---------------- */
  // 本模块并入「拥挤度与头寸」页后，头部 id 可能缺席，逐个判空
  const set = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
  set('mmFrom', M.from || '—');
  set('mmDays', N);
  set('mmAsOf', M.asof || '—');
  set('mmCalibDate', M.asof || '—');

  /* ---------------- 口径标注 ---------------- */
  (function caliber() {
    const ul = $('#mmCaliber');
    if (ul && (M.caliber || []).length) {
      ul.innerHTML = M.caliber.map(c => `<li>${c}</li>`).join('');
    }
    const box = $('#mmUnavailable');
    if (box && (M.unavailable || []).length) {
      box.hidden = false;
      box.innerHTML = '<b>本页未提供的指标（数据源不可得）：</b><ul>'
        + M.unavailable.map(c => `<li>${c}</li>`).join('') + '</ul>';
    }
  })();

  /* ---------------- KPI ---------------- */
  (function kpis() {
    const kp = $('#mmKpis');
    if (!kp) return;
    const bal = R.bal || [], net = R.net || [], ma = R.ma20 || [];
    const rmv = R2.bal_over_mv || [], rbuy = R2.buy_over_turnover || [];
    const items = [
      { label: '融资余额', v: lastVal(bal), unit: '亿元', sub: '沪深两市合计', noSign: true, color: BLUE },
      { label: '融资净买入', v: lastVal(net), unit: '亿元',
        sub: '买入额 − 偿还额', color: (lastVal(net) || 0) >= 0 ? RED : GREEN },
      { label: '余额 / 流通市值', v: lastVal(rmv), unit: '%',
        sub: '沪市口径 · 杠杆强度', noSign: true, color: GOLD },
      { label: '融资买入 / 成交额', v: lastVal(rbuy), unit: '%',
        sub: '杠杆参与度', noSign: true, color: GOLD },
      { label: '净买入历史分位', v: pctile(net, lastVal(net)), unit: '%',
        sub: `样本 ${net.filter(x => x != null).length} 天`, noSign: true, color: GOLD },
    ];
    kp.innerHTML = items.map(k => `
      <div class="kpi" style="border-top:2px solid ${k.color}">
        <label>${k.label}</label>
        <div class="v">${k.v === null || k.v === undefined ? '—'
          : (k.noSign ? k.v.toFixed(2) : num(k.v, 2))}<small>${k.unit}</small></div>
        <div class="sub"><span>${k.sub}</span></div>
      </div>`).join('');
  })();

  /* 分子含 ETF、分母只含股票：把偏差量就地标出来，不藏在口径卡里 */
  (function buyCaveat() {
    const e = M.etf_share, el = $('#mmBuyEtf');
    if (!el || !e) return;
    el.textContent = `　其中 ETF/LOF 融资买入 ${e.rzmre_etf} 亿（占 ${e.share_pct}%，${e.n_etf} 只），`
      + '分母只含股票，故水平值偏高';
  })();

  /* ---------------- 图表骨架 ---------------- */
  const charts = [];
  function mk(el, opt) {
    if (!el) return null;
    const c = echarts.init(el, null, { renderer: 'canvas' });
    if (opt) c.setOption(opt);
    window.addEventListener('resize', () => c.resize());
    charts.push(c);
    return c;
  }
  // 默认 3 年：1 年窗口看不到比率的完整区间（全样本 1.55~2.46%），
  // 会把「现在 2.0% 处在什么位置」这个最关键的信息裁掉
  const state = { idx: 'sh', range: '3y', ma: 'ma5' };
  const SPAN = { '1y': 244, '3y': 732, 'all': null };
  const i0 = () => (SPAN[state.range] == null ? 0 : Math.max(0, N - SPAN[state.range]));
  const maLabel = () => (state.ma === 'ma20' ? 'MA20' : 'MA5');
  // 均线一律金色虚线：与余额/比率的实线区分开，又不抢指数（雾蓝）的位置
  // 均线用虚线；配色按主线的冷暖反着来——图 2 主线是深蓝，均线用金；
  // 比率图主线本身就是金，均线换成更深的暗金，读起来是"同一条线的平滑版"
  const maSeries = (arr, a, color) => ({
    name: maLabel(), type: 'line', yAxisIndex: 0, data: (arr || []).slice(a),
    symbol: 'none', z: 5,
    lineStyle: { width: 1.5, color: color || GOLD, type: 'dashed' }
  });
  const MA_DARK = '#6b5508';
  const idxSeries = () => (state.idx === 'hs300' ? I.hs300 : I.sh) || [];

  const xAxis = ds => ({
    type: 'category', data: ds, boundaryGap: true, axisTick: { show: false },
    axisLine: { lineStyle: { color: '#e2e4e9' } },
    axisLabel: { ...text, formatter: v => String(v).slice(2, 7).replace('-', '/'), hideOverlap: true }
  });
  const yAxis = (name, opt) => Object.assign({
    type: 'value', name, position: 'left',
    nameTextStyle: { ...text, fontSize: 10, color: '#a0a7b4' },
    splitLine: { lineStyle: { color: '#eef0f3' } }, axisLabel: text,
    scale: true, axisLine: { show: false }, axisTick: { show: false }
  }, opt || {});
  const idxAxis = name => yAxis(name, {
    position: 'right', splitLine: { show: false },
    nameTextStyle: { ...text, fontSize: 10, color: IDX },
    axisLabel: { ...text, fontSize: 10.5, color: IDX }
  });
  const zoom = () => [{ type: 'inside', xAxisIndex: [0], start: 0, end: 100 }];

  /* ============ 图 1：融资净买入（柱）+ 指数 ============ */
  const netChart = mk($('#chartNet'), {});
  function renderNet() {
    const a = i0();
    const ds = dates.slice(a);
    const net = (R.net || []).slice(a);
    const px = idxSeries().slice(a);
    const neg = net.filter(v => v != null && v < 0).length;
    netChart.setOption({
      animation: false,
      grid: { left: 56, right: 62, top: 30, bottom: 30 },
      legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 8, itemGap: 16, textStyle: text,
        data: ['融资净买入', '指数'] },
      tooltip: {
        ...tipBase, axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(0,6,40,.04)' } },
        formatter: p => {
          const k = dates.indexOf(p[0].axisValue);
          const n = net[k - a], x = px[k - a];
          return `<div style="font-family:monospace;color:#b9bfd6;margin-bottom:5px">${p[0].axisValue}</div>`
            + tipRow('融资净买入', n == null ? '—' : num(n, 2) + ' 亿', n == null ? null : (n >= 0 ? '#ffb9c2' : '#8fe0c5'))
            + tipRow('融资余额', (R.bal[k] == null) ? '—' : num(R.bal[k], 2, false) + ' 亿')
            + tipRow('指数', x == null ? '—' : x.toFixed(2));
        }
      },
      xAxis: xAxis(ds),
      yAxis: [yAxis('亿元'), idxAxis('点')],
      dataZoom: zoom(),
      series: [
        { name: '融资净买入', type: 'bar', yAxisIndex: 0, data: net, barMaxWidth: 6, z: 3,
          itemStyle: { color: p => (p.value == null ? 'transparent' : (p.value >= 0 ? 'rgba(199,0,11,.72)' : 'rgba(13,122,99,.68)')) } },
        { name: '指数', type: 'line', yAxisIndex: 1, data: px, symbol: 'none', z: 4,
          lineStyle: { width: 1.7, color: IDX },
          endLabel: { show: true, distance: 4, fontSize: 10.5, color: IDX, fontFamily: 'monospace',
            formatter: p => p.value == null ? '' : p.value.toFixed(0) } }
      ]
    }, true);
  }

  /* ============ 图 2：融资余额 + 均线 + 指数 ============ */
  const balChart = mk($('#chartBal'), {});
  function renderBal() {
    const a = i0();
    const ds = dates.slice(a);
    const ma = R[state.ma] || [];
    balChart.setOption({
      animation: false,
      grid: { left: 62, right: 62, top: 30, bottom: 30 },
      legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 8, itemGap: 16, textStyle: text,
        data: ['融资余额', maLabel(), '指数'] },
      tooltip: {
        ...tipBase, formatter: p => {
          const k = dates.indexOf(p[0].axisValue);
          return `<div style="font-family:monospace;color:#b9bfd6;margin-bottom:5px">${p[0].axisValue}</div>`
            + tipRow('融资余额', R.bal[k] == null ? '—' : num(R.bal[k], 2, false) + ' 亿')
            + tipRow(maLabel(), ma[k] == null ? '—' : num(ma[k], 2, false) + ' 亿')
            + tipRow('指数', idxSeries()[k] == null ? '—' : idxSeries()[k].toFixed(2));
        }
      },
      xAxis: xAxis(ds),
      yAxis: [yAxis('亿元'), idxAxis('点')],
      dataZoom: zoom(),
      series: [
        { name: '融资余额', type: 'line', yAxisIndex: 0, data: (R.bal || []).slice(a), symbol: 'none', z: 4,
          lineStyle: { width: 2.0, color: BLUE },
          areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: 'rgba(0,0,102,.10)' }, { offset: 1, color: 'rgba(0,0,102,0)' }]) } },
        maSeries(ma, a),
        { name: '指数', type: 'line', yAxisIndex: 1, data: idxSeries().slice(a), symbol: 'none', z: 2,
          lineStyle: { width: 1.7, color: IDX, shadowColor: '#fff', shadowBlur: 3 } }
      ]
    }, true);
  }

  /* ============ 图 3/4：比率 + 指数（共用骨架） ============ */
  function ratioChart(el, dataArr, name, unit, maKey) {
    const pickMa = () => ((R2.ma || {})[maKey] || {})[state.ma] || [];
    const c = mk(el, {});
    function draw() {
      const a = i0();
      const ds = dates.slice(a);
      const v = (dataArr || []).slice(a);
      const px = idxSeries().slice(a);
      c.setOption({
        animation: false,
        grid: { left: 54, right: 62, top: 30, bottom: 30 },
        legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 8, itemGap: 16, textStyle: text,
          data: [name, maLabel(), '指数'] },
        tooltip: {
          ...tipBase, formatter: p => {
            const k = dates.indexOf(p[0].axisValue);
            const m = pickMa()[k];
            return `<div style="font-family:monospace;color:#b9bfd6;margin-bottom:5px">${p[0].axisValue}</div>`
              + tipRow(name, dataArr[k] == null ? '—' : dataArr[k].toFixed(2) + unit)
              + tipRow(maLabel(), m == null ? '—' : m.toFixed(2) + unit)
              + tipRow('指数', idxSeries()[k] == null ? '—' : idxSeries()[k].toFixed(2));
          }
        },
        xAxis: xAxis(ds),
        yAxis: [yAxis(unit), idxAxis('点')],
        dataZoom: zoom(),
        series: [
          { name: name, type: 'line', yAxisIndex: 0, data: v, symbol: 'none', z: 4,
            lineStyle: { width: 2.0, color: GOLD },
            areaStyle: { color: 'rgba(168,137,10,.10)' },
            endLabel: { show: true, distance: 4, fontSize: 10, color: GOLD, fontFamily: 'monospace',
              formatter: p => p.value == null ? '' : p.value.toFixed(2) } },
          maSeries(pickMa(), a, MA_DARK),
          { name: '指数', type: 'line', yAxisIndex: 1, data: px, symbol: 'none', z: 2,
            lineStyle: { width: 1.7, color: IDX } }
        ]
      }, true);
    }
    draw();
    return draw;
  }
  const redrawRatioMv = ratioChart($('#chartRatioMv'), R2.bal_over_mv, '沪市余额/流通市值', '%', 'bal_over_mv');
  const redrawRatioBuy = ratioChart($('#chartRatioBuy'), R2.buy_over_turnover, '融资买入/成交额', '%', 'buy_over_turnover');

  /* ============ 图 5：分行业融资净买入 ============ */
  const indChart = mk($('#chartInd'), {});
  function renderInd() {
    const ind = D.industry || {};
    const ds = ind.dates || [];
    if (ds.length < 1) return;
    const today = ind.data[ds[ds.length - 1]] || {};
    const prev = ds.length > 1 ? (ind.data[ds[ds.length - 2]] || {}) : {};
    $('#mmIndDate').textContent = ds[ds.length - 1] + (ds.length > 1 ? '（对比 ' + ds[ds.length - 2] + '）' : '');

    const names = Object.keys(today);
    const sorted = names.slice().sort((a, b) => (today[b] || 0) - (today[a] || 0));
    const top = sorted.slice(0, 10), bot = sorted.slice(-10);
    const pick = top.concat(bot.filter(x => !top.includes(x)));
    // 横向柱按数值升序排列，最高在顶部
    const rows = pick.slice().sort((a, b) => (today[a] || 0) - (today[b] || 0));

    indChart.setOption({
      animation: false,
      grid: { left: 92, right: 48, top: 28, bottom: 26 },
      legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 8, itemGap: 16, textStyle: text,
        data: ['当日', '前一交易日'] },
      tooltip: {
        ...tipBase, axisPointer: { type: 'shadow' },
        formatter: p => {
          const i = p[0].dataIndex;
          const nm = rows[i];
          return `<div style="color:#b9bfd6;margin-bottom:5px">${nm}</div>`
            + tipRow('当日', today[nm] == null ? '—' : num(today[nm], 2) + ' 亿',
                today[nm] == null ? null : (today[nm] >= 0 ? '#ffb9c2' : '#8fe0c5'))
            + tipRow('前一交易日', prev[nm] == null ? '—' : num(prev[nm], 2) + ' 亿',
                prev[nm] == null ? null : (prev[nm] >= 0 ? '#ffb9c2' : '#8fe0c5'));
        }
      },
      xAxis: yAxis('亿元', { position: 'bottom', nameLocation: 'middle', nameGap: 24 }),
      yAxis: {
        type: 'category', data: rows, axisTick: { show: false },
        axisLine: { lineStyle: { color: '#e2e4e9' } },
        axisLabel: { ...text, fontSize: 10.5 }
      },
      series: [
        { name: '前一交易日', type: 'bar', data: rows.map(n => prev[n] == null ? null : prev[n]),
          barMaxWidth: 7, z: 2, itemStyle: { color: 'rgba(105,112,127,.30)', borderRadius: 1 } },
        { name: '当日', type: 'bar', data: rows.map(n => today[n] == null ? null : today[n]),
          barMaxWidth: 7, z: 3,
          itemStyle: { color: p => (p.value == null ? 'transparent' : (p.value >= 0 ? 'rgba(199,0,11,.78)' : 'rgba(13,122,99,.72)')), borderRadius: 1 },
          markLine: { silent: true, symbol: 'none', label: { show: false },
            lineStyle: { color: '#b9bfd6', type: 'dashed', width: 1 }, data: [{ xAxis: 0 }] } }
      ]
    }, true);
  }

  /* ---------------- 交互 ---------------- */
  function renderAll() { renderNet(); renderBal(); redrawRatioMv(); redrawRatioBuy(); }

  $$('#mmIdxSeg button').forEach(b => b.addEventListener('click', () => {
    $$('#mmIdxSeg button').forEach(x => x.classList.remove('on'));
    b.classList.add('on'); state.idx = b.dataset.i; renderAll();
  }));
  $$('#mmRangeSeg button').forEach(b => b.addEventListener('click', () => {
    $$('#mmRangeSeg button').forEach(x => x.classList.remove('on'));
    b.classList.add('on'); state.range = b.dataset.r; renderAll();
  }));
  $$('#mmMaSeg button').forEach(b => b.addEventListener('click', () => {
    $$('#mmMaSeg button').forEach(x => x.classList.remove('on'));
    b.classList.add('on'); state.ma = b.dataset.m; renderAll();
  }));

  renderAll();
  renderInd();
})();
