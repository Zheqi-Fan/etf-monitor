/* ETF 资金流监测 · 港股与南向资金子页 */
(function () {
  const H = window.HK_DATA;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));

  if (!H) {
    $$('.hk-empty').forEach(e => { e.hidden = false; });
    return;
  }

  const RED = '#c7000b', GREEN = '#0d7a63', BLUE = '#000066', GOLD = '#a8890a';
  const chartText = { color: '#69707f', fontSize: 11, fontFamily: '-apple-system,PingFang SC,sans-serif' };
  const tipBase = {
    trigger: 'axis', backgroundColor: 'rgba(0,0,45,.95)', borderWidth: 0,
    textStyle: { color: '#e9ecf5', fontSize: 12 }
  };

  const M = H.meta || {};
  const dates = H.dates || [];
  const idx = dates.length - 1;

  function num(v, d = 1, sign = true) {
    if (v === null || v === undefined || Number.isNaN(v)) return '—';
    const s = Math.abs(v).toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
    if (sign) return (v > 0 ? '+' : v < 0 ? '−' : '') + s;
    return (v < 0 ? '−' : '') + s;
  }
  const cls = v => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');

  $('#hkAsOf').textContent = M.generated_at || '—';
  $('#hkFrom').textContent = M.from || '—';
  $('#hkDays').textContent = (M.days || 0).toLocaleString('zh-CN');
  if (M.top10_date) {
    const d = String(M.top10_date);
    $('#hkTopDate').textContent = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
  }

  /* ---------------- KPI ---------------- */
  const kp = $('#hkKpis');
  if (kp) {
    const items = [
      { label: '南向年内净买入', v: num(M.south_ytd, 0) + ' 亿',
        sub: (M.asof || '').slice(0, 4) + ' 年至今累计', color: BLUE },
      { label: '南向 20 日净买入', v: num(M.south_20d, 0) + ' 亿',
        sub: '滚动 20 个交易日', color: M.south_20d >= 0 ? RED : GREEN },
      { label: '恒生指数', v: num(H.hsi[idx], 0, false),
        sub: '国企指数 ' + num((H.hscei || [])[idx], 0, false)
           + ' · 恒生科技 ' + num(H.hstech[idx], 0, false), color: GOLD },
      { label: 'AH 溢价指数', v: M.ah === null || M.ah === undefined ? '—' : num(M.ah, 2, false),
        sub: (M.ah_chg === null || M.ah_chg === undefined
              ? (String(M.ah_at || '').replace(' 快照', '') || '仅当前值')
              : num(M.ah_chg, 2) + '%')
          + (M.ah_hist_days > 1 ? ` · 已累计 ${M.ah_hist_days} 个交易日快照` : ' · 该指数无公开历史，本站起每日快照'), color: '#5b7cc4' },
    ];
    kp.innerHTML = items.map(k => `
      <div class="kpi" style="border-top:2px solid ${k.color}">
        <label>${k.label}</label>
        <div class="v">${k.v}</div>
        <div class="sub"><span>${k.sub}</span></div>
      </div>`).join('');
  }

  /* ---------------- 区间 ---------------- */
  const state = { range: 'all' };
  const START = { '1y': 1, '3y': 3, '5y': 5 };
  function startIndex(range) {
    if (range === 'all') return 0;
    const n = START[range];
    if (!n) return 0;
    const last = new Date(dates[idx] + 'T00:00:00');
    last.setFullYear(last.getFullYear() - n);
    const iso = last.toISOString().slice(0, 10);
    const i = dates.findIndex(d => d >= iso);
    return i < 0 ? 0 : i;
  }
  const xInt = n => (window.innerWidth < 720 ? Math.max(1, Math.floor(n / 4)) : 'auto');
  const xAxisBase = ds => ({
    type: 'category', data: ds, boundaryGap: false, axisTick: { show: false },
    axisLine: { lineStyle: { color: '#e2e4e9' } },
    axisLabel: { ...chartText, formatter: v => v.slice(2, 7).replace('-', '/'), hideOverlap: true, interval: xInt(ds.length) }
  });

  const charts = [];
  function mk(el, opt) {
    if (!el) return null;
    const c = echarts.init(el, null, { renderer: 'canvas' });
    c.setOption(opt);
    charts.push(c);
    return c;
  }
  function setOpt(c, opt) { if (c) c.setOption(opt, true); }

  const flowIdxChart = mk($('#chartHkFlowIdx'), {});
  const shareChart = mk($('#chartHkShare'), {});
  const normChart = mk($('#chartHkNorm'), {});

  /* ---------------- 南向净买入 vs 港股指数（合并图） ---------------- */
  // 独立状态：这张图的区间与指数切换不影响其它图（成交占比/归一化仍跟随顶部 seg）
  const flowState = { range: '1y', idx: 'hsi' };
  const IDX_META = {
    hsi:    { name: '恒生指数', color: GOLD,      data: () => H.hsi },
    hstech: { name: '恒生科技', color: '#5b7cc4', data: () => H.hstech },
  };

  function renderFlowIdx() {
    const i0 = startIndex(flowState.range);
    const ds = dates.slice(i0);
    const net = (H.net || []).slice(i0);
    const m = IDX_META[flowState.idx] || IDX_META.hsi;
    const px = (m.data() || []).slice(i0);

    setOpt(flowIdxChart, {
      animation: false,
      grid: { left: 56, right: 62, top: 34, bottom: 30 },
      legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 8, itemGap: 14, textStyle: chartText,
        data: ['日净买入', m.name] },
      tooltip: {
        ...tipBase,
        axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(0,6,40,.04)' } },
        formatter: p => {
          const k = p[0].dataIndex;
          const n = net[k], x = px[k];
          const row = (label, val, color) =>
            `<div style="display:flex;justify-content:space-between;gap:22px;line-height:1.85">`
            + `<span style="color:#b9bfd6">${label}</span>`
            + `<b style="font-family:monospace;color:${color || '#e9ecf5'}">${val}</b></div>`;
          return `<div style="font-family:monospace;color:#b9bfd6;margin-bottom:5px">${p[0].axisValue}</div>`
            + row('日净买入', n == null ? '—' : num(n, 1) + ' 亿',
                  n == null ? null : (n >= 0 ? '#8fe0c5' : '#ffb9c2'))
            + row(m.name, x == null ? '—' : num(x, 0, false), m.color);
        }
      },
      xAxis: xAxisBase(ds),
      yAxis: [
        {
          type: 'value', name: '亿', nameLocation: 'end', nameGap: 8,
          nameTextStyle: { ...chartText, fontSize: 10, color: '#a0a7b4', align: 'right' },
          splitLine: { lineStyle: { color: '#eef0f3' } }, axisLabel: chartText,
          axisLine: { show: false }, axisTick: { show: false }
        },
        {
          type: 'value', name: '点', nameLocation: 'end', nameGap: 8, position: 'right',
          nameTextStyle: { ...chartText, fontSize: 10, color: '#a0a7b4', align: 'left' },
          splitLine: { show: false }, axisLabel: chartText,
          scale: true, axisLine: { show: false }, axisTick: { show: false }   // 指数轴自适应，不拉到零
        }
      ],
      series: [
        {
          name: '日净买入', type: 'bar', yAxisIndex: 0, data: net, barMaxWidth: 5, z: 3,
          // 绿涨红跌：净买入为正涂绿，为负涂红
          itemStyle: { color: p => (p.value == null ? 'transparent'
            : (p.value >= 0 ? 'rgba(13,122,99,.72)' : 'rgba(199,0,11,.72)')) },
          markLine: { silent: true, symbol: 'none', lineStyle: { color: 'rgba(0,6,40,.2)' },
                      label: { show: false }, data: [{ yAxis: 0 }] }
        },
        {
          name: m.name, type: 'line', yAxisIndex: 1, data: px, symbol: 'none', z: 5,
          lineStyle: { width: 1.5, color: m.color, type: 'dashed' },
          endLabel: { show: true, distance: 4, fontSize: 10, color: m.color,
            fontFamily: 'monospace', formatter: p => p.value == null ? '' : p.value.toFixed(0) }
        }
      ]
    });
  }

  /* ---------------- 三大指数归一化 ---------------- */
  const norm = arr => {
    const b = (arr || []).find(v => v != null);
    return b ? arr.map(v => (v == null ? null : +(v / b * 100).toFixed(2))) : [];
  };
  function renderNorm() {
    const i0 = startIndex(state.range);
    const ds = dates.slice(i0);
    const hsi = norm(H.hsi.slice(i0));
    const hscei = norm(H.hscei ? H.hscei.slice(i0) : null);
    const hstech = norm(H.hstech.slice(i0));
    const lines = [
      { name: '恒生指数', data: hsi, color: BLUE, width: 2.2 },
      { name: '国企指数', data: hscei, color: GOLD, width: 1.8 },
      { name: '恒生科技', data: hstech, color: 'rgba(2,2,181,.45)', width: 1.5 }
    ].filter(l => l.data.length);

    setOpt(normChart, {
      animation: false,
      grid: { left: 50, right: 58, top: 30, bottom: 24 },
      legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 8, itemGap: 14, textStyle: chartText,
        data: lines.map(l => l.name) },
      tooltip: {
        ...tipBase,
        formatter: p => `<div style="font-family:monospace;color:#b9bfd6;margin-bottom:5px">${p[0].axisValue}</div>`
          + p.map(x => `<div style="display:flex;justify-content:space-between;gap:22px"><span>${x.seriesName}</span>`
            + `<b style="font-family:monospace;color:${x.value >= 100 ? '#ffb9c2' : '#8fe0c5'}">`
            + `${x.value == null ? '—' : (x.value >= 100 ? '+' : '') + (x.value - 100).toFixed(1) + '%'}</b></div>`).join('')
      },
      xAxis: { ...xAxisBase(ds), boundaryGap: false },
      yAxis: {
        type: 'value', name: '指数化', nameLocation: 'end', nameGap: 8,
        nameTextStyle: { ...chartText, fontSize: 10, color: '#a0a7b4', align: 'right' },
        splitLine: { lineStyle: { color: '#eef0f3' } }, axisLabel: chartText,
        scale: true, axisLine: { show: false }, axisTick: { show: false }
      },
      series: lines.map(l => ({
        name: l.name, type: 'line', data: l.data, symbol: 'none',
        lineStyle: { width: l.width, color: l.color }, z: 3,
        endLabel: { show: true, distance: 4, fontSize: 10, color: l.color, fontFamily: 'monospace',
                    formatter: p => p.value == null ? '' : p.value.toFixed(0) }
      }))
    });
  }

  /* ---------------- 南向成交占比 ---------------- */
  // 成交占比也有自己的指数/区间切换，默认近一年
  const shareState = { range: '1y', idx: 'hsi' };

  function renderShare() {
    const i0 = startIndex(shareState.range);
    const ds = dates.slice(i0);
    const share = H.share.slice(i0);
    // 20 日均值在整条序列上算完再切，避免窗口开头空一截
    const ma = H.share.map((v, i) => {
      if (i < 19) return null;
      let s = 0, c = 0;
      for (let j = i - 19; j <= i; j++) { if (H.share[j] != null) { s += H.share[j]; c++; } }
      return c ? +(s / c).toFixed(2) : null;
    }).slice(i0);
    const m = IDX_META[shareState.idx] || IDX_META.hsi;
    const px = (m.data() || []).slice(i0);
    setOpt(shareChart, {
      animation: false,
      grid: { left: 46, right: 58, top: 30, bottom: 24 },
      legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 8, itemGap: 14, textStyle: chartText,
        data: ['南向成交占比', '20日均值', m.name] },
      tooltip: {
        ...tipBase,
        formatter: p => {
          const k = p[0].dataIndex;
          const row = (label, val, color) =>
            `<div style="display:flex;justify-content:space-between;gap:22px;line-height:1.85">`
            + `<span style="color:#b9bfd6">${label}</span>`
            + `<b style="font-family:monospace;color:${color || '#e9ecf5'}">${val}</b></div>`;
          return `<div style="font-family:monospace;color:#b9bfd6;margin-bottom:5px">${p[0].axisValue}</div>`
            + row('南向成交占比', share[k] == null ? '—' : num(share[k], 2, false) + '%')
            + row('20日均值', ma[k] == null ? '—' : num(ma[k], 2, false) + '%')
            + row(m.name, px[k] == null ? '—' : num(px[k], 0, false), m.color);
        }
      },
      xAxis: xAxisBase(ds),
      yAxis: [
        {
          type: 'value', name: '%', nameLocation: 'end', nameGap: 8,
          nameTextStyle: { ...chartText, fontSize: 10, color: '#a0a7b4', align: 'right' },
          splitLine: { lineStyle: { color: '#eef0f3' } }, axisLabel: chartText,
          axisLine: { show: false }, axisTick: { show: false }
        },
        {
          type: 'value', name: '点', nameLocation: 'end', nameGap: 8, position: 'right',
          nameTextStyle: { ...chartText, fontSize: 10, color: '#a0a7b4', align: 'left' },
          splitLine: { show: false }, axisLabel: chartText,
          scale: true, axisLine: { show: false }, axisTick: { show: false }
        }
      ],
      series: [
        {
          name: '南向成交占比', type: 'line', data: share, symbol: 'none',
          lineStyle: { width: 1.2, color: 'rgba(0,0,102,.55)' },
          areaStyle: { color: 'rgba(0,0,102,.07)' }
        },
        { name: '20日均值', type: 'line', data: ma, symbol: 'none', lineStyle: { width: 1.6, color: GOLD } },
        {
          name: m.name, type: 'line', yAxisIndex: 1, data: px, symbol: 'none', z: 5,
          lineStyle: { width: 1.5, color: m.color, type: 'dashed' },
          endLabel: { show: true, distance: 4, fontSize: 10, color: m.color,
            fontFamily: 'monospace', formatter: p => p.value == null ? '' : p.value.toFixed(0) }
        }
      ]
    });
  }

  /* ---------------- 十大成交股 ---------------- */
  const tb = $('#hkTopTable tbody');
  if (tb) {
    const rows = H.top10 || [];
    tb.innerHTML = rows.length ? rows.map(r => `<tr>
      <td class="mono">${r.code}</td>
      <td>${r.name}</td>
      <td class="num">${r.close == null ? '—' : num(r.close, 2, false)}</td>
      <td class="num ${cls(r.pct)}">${r.pct == null ? '—' : num(r.pct, 2) + '%'}</td>
      <td class="num ${cls(r.net)}">${r.net == null ? '—' : num(r.net, 2) + ' 亿'}</td>
      <td class="num">${r.turnover ? num(r.turnover, 1, false) + ' 亿' : '—'}</td>
      <td class="num">${r.rank == null ? '—' : r.rank}</td>
    </tr>`).join('') : '<tr><td colspan="7" class="muted">暂无数据</td></tr>';
  }

  /* ---------------- 区间按钮（成交占比 / 归一化共用） ---------------- */
  $$('#hkRangeSeg button').forEach(b => b.addEventListener('click', () => {
    $$('#hkRangeSeg button').forEach(x => x.classList.remove('on'));
    b.classList.add('on');
    state.range = b.dataset.r;
    renderNorm(); renderShare();
  }));

  /* ---------------- 合并图自己的两个切换 ---------------- */
  $$('#hkIdxSeg button').forEach(b => b.addEventListener('click', () => {
    $$('#hkIdxSeg button').forEach(x => x.classList.remove('on'));
    b.classList.add('on');
    flowState.idx = b.dataset.i;
    renderFlowIdx();
  }));
  $$('#hkFlowSeg button').forEach(b => b.addEventListener('click', () => {
    $$('#hkFlowSeg button').forEach(x => x.classList.remove('on'));
    b.classList.add('on');
    flowState.range = b.dataset.r;
    renderFlowIdx();
  }));

  /* ---------------- 成交占比的两个切换 ---------------- */
  $$('#hkShareIdxSeg button').forEach(b => b.addEventListener('click', () => {
    $$('#hkShareIdxSeg button').forEach(x => x.classList.remove('on'));
    b.classList.add('on');
    shareState.idx = b.dataset.i;
    renderShare();
  }));
  $$('#hkShareSeg button').forEach(b => b.addEventListener('click', () => {
    $$('#hkShareSeg button').forEach(x => x.classList.remove('on'));
    b.classList.add('on');
    shareState.range = b.dataset.r;
    renderShare();
  }));

  renderFlowIdx();
  renderNorm();
  renderShare();

  let rt;
  window.addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => {
      charts.forEach(c => c.resize());
      renderFlowIdx(); renderNorm(); renderShare();
    }, 150);
  });
})();
