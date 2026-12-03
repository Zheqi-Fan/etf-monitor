/* 两融场景详解页 · 由 margin_ashare_data.js 驱动 */
(function () {
  const D = window.MARGIN_ASHARE;
  const $ = (s, el = document) => el.querySelector(s);

  const BLUE = '#000066', RED = '#c7000b', GREEN = '#0d7a63', GOLD = '#a8890a';
  const text = { color: '#69707f', fontSize: 11, fontFamily: '-apple-system,PingFang SC,sans-serif' };
  const tipBase = {
    trigger: 'axis', backgroundColor: 'rgba(0,0,45,.95)', borderWidth: 0,
    textStyle: { color: '#e9ecf5', fontSize: 12 }
  };
  const tipRow = (n, t, c) => `<div style="display:flex;justify-content:space-between;gap:22px">`
    + `<span style="color:#b9bfd6">${n}</span>`
    + `<b style="font-family:monospace;color:${c || '#e9ecf5'}">${t}</b></div>`;

  // 六个场景的配色与文案（与「拥挤度与两融」页的判定完全一致）
  const SCENE = {
    A: { name: '趋势增强', color: GREEN, fill: 'rgba(13,122,99,.10)',
      rule: '净买入 > 0 且 指数上涨',
      mean: '资金与价格同向向上，杠杆在助推。',
      todo: '延续性通常更好。但要盯住「净买入转负 + 指数滞涨」这个衰竭组合，它是这一档结束的方式。' },
    A2: { name: '逆势加杠杆', color: '#2f6fa8', fill: 'rgba(47,111,168,.10)',
      rule: '净买入 > 0 但 指数不涨',
      mean: '资金在进、价格不跟。低位是埋伏，高位是硬扛。',
      todo: '用杠杆水位分档：70 分位以上视为高位硬扛，回撤会被杠杆放大；以下视为提前埋伏，等反转确认再跟。' },
    B: { name: '降杠杆预警', color: '#c86e14', fill: 'rgba(200,110,20,.10)',
      rule: '净买入转负 且 水位 ≥ 70 分位',
      mean: '存量还在高位，但增量已经撤了。',
      todo: '最典型的情绪降温信号。位置越高越要当心，这一档常出现在顶部之后而不是之前。' },
    C: { name: '空头升温', color: RED, fill: 'rgba(199,0,11,.09)',
      rule: '融券 20 日在增 且 指数走弱',
      mean: '抛压或对冲需求抬头，短期波动放大。',
      todo: '当风险雷达用：核对是否临近关键位置、是否有事件驱动。融券不等于「必跌」，也可能是套利与做市。' },
    D: { name: '分歧放大', color: '#6a4a9c', fill: 'rgba(106,74,156,.11)',
      rule: '净买入 > 0 且 融券 20 日也在增',
      mean: '多空同时上杠杆，博弈升级。',
      todo: '这不是方向信号，是波动信号——容易走出急拉、急跌、逼空、踩踏。降方向执念，优先管仓位与止损。' },
    E: { name: '去杠杆', color: '#69707f', fill: 'rgba(105,112,127,.08)',
      rule: '净买入 ≤ 0 且 水位 < 70 分位',
      mean: '融资在撤、水位不高，杠杆在收缩。',
      todo: '防守格局。等净买入与指数同时转正再谈进攻。' }
  };

  const num = (v, d = 1, sign = true) => {
    if (v === null || v === undefined || Number.isNaN(v)) return '—';
    const s = Math.abs(v).toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
    return (sign ? (v > 0 ? '+' : v < 0 ? '−' : '') : (v < 0 ? '−' : '')) + s;
  };

  if (!D || !D.scene) {
    document.querySelectorAll('.chart, .sc-legend, table').forEach(e => { e.hidden = true; });
    return;
  }

  const S = D.scene, all = D.dates || [];
  const N = all.length, W = S.window_days || 244;
  const start = Math.max(0, N - W);
  const dates = all.slice(start);
  const px = (D.index.sh || []).slice(start);
  const net = (D.rz.net || []).slice(start);
  const codes = S.codes || [];
  const eps = (S.episodes || []).filter(e => SCENE[e.code]);
  const picks = (S.picks || []).filter(e => SCENE[e.code]);

  /* ---------------- 头部读数 ---------------- */
  $('#scRange').textContent = `${dates[0]} ~ ${dates[dates.length - 1]}`;
  const cnt = $('#scEpsCount');
  if (cnt) cnt.textContent = eps.length;

  /* ---------------- 图例 ---------------- */
  (function legend() {
    const box = $('#scLegend');
    if (!box) return;
    const dist = S.dist || {};
    box.innerHTML = Object.keys(SCENE).map(k => {
      const s = SCENE[k], d = dist[k] || 0;
      return `<span class="sc-chip" style="border-color:${s.color}">
        <i style="background:${s.fill};border-color:${s.color}"></i>${s.name}
        <em>${d} 天</em></span>`;
    }).join('');
  })();

  /* ---------------- 主图 ---------------- */
  (function chart() {
    const el = $('#scChart');
    if (!el || !window.echarts) return;
    const c = echarts.init(el, null, { renderer: 'canvas' });
    const area = eps.map(e => ([
      { xAxis: e.from, itemStyle: { color: SCENE[e.code].fill } },
      { xAxis: e.to }
    ]));
    const nameOf = d => {
      const k = dates.indexOf(d);
      return k >= 0 ? codes[k] : null;
    };
    c.setOption({
      animation: false,
      grid: { left: 58, right: 62, top: 34, bottom: 34 },
      legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 8, itemGap: 16, textStyle: text,
        data: ['上证综指', '融资 5 日净买入'] },
      tooltip: {
        ...tipBase, axisPointer: { type: 'line', lineStyle: { color: '#c8cbd4' } },
        formatter: p => {
          const d = p[0].axisValue, k = dates.indexOf(d);
          const c5 = codes[k] ? SCENE[codes[k]] : null;
          const n5 = (() => {
            const sl = net.slice(Math.max(0, k - 4), k + 1);
            return sl.some(v => v == null) ? null : sl.reduce((a, b) => a + b, 0);
          })();
          return `<div style="font-family:monospace;color:#b9bfd6;margin-bottom:5px">${d}</div>`
            + tipRow('场景', c5 ? c5.name : '—', c5 ? c5.color : null)
            + tipRow('上证综指', px[k] == null ? '—' : px[k].toFixed(2))
            + tipRow('融资 5 日净买入', n5 == null ? '—' : num(n5, 0) + ' 亿',
              n5 == null ? null : (n5 >= 0 ? '#ffb9c2' : '#8fe0c5'));
        }
      },
      xAxis: {
        type: 'category', data: dates, boundaryGap: false, axisTick: { show: false },
        axisLine: { lineStyle: { color: '#e2e4e9' } },
        axisLabel: { ...text, formatter: v => String(v).slice(2, 7).replace('-', '/'), hideOverlap: true }
      },
      yAxis: [
        { type: 'value', name: '点', scale: true, nameTextStyle: { ...text, fontSize: 10, color: '#a0a7b4' },
          splitLine: { lineStyle: { color: '#eef0f3' } }, axisLabel: text,
          axisLine: { show: false }, axisTick: { show: false } },
        { type: 'value', name: '亿元', position: 'right', splitLine: { show: false },
          nameTextStyle: { ...text, fontSize: 10, color: GOLD },
          axisLabel: { ...text, fontSize: 10, color: GOLD },
          axisLine: { show: false }, axisTick: { show: false } }
      ],
      series: [
        { name: '融资 5 日净买入', type: 'bar', yAxisIndex: 1, z: 2, barMaxWidth: 5,
          data: net.map((_, k) => {
            const sl = net.slice(Math.max(0, k - 4), k + 1);
            return sl.some(v => v == null) ? null : +sl.reduce((a, b) => a + b, 0).toFixed(1);
          }),
          itemStyle: { color: p => (p.value == null ? 'transparent'
            : (p.value >= 0 ? 'rgba(199,0,11,.30)' : 'rgba(13,122,99,.28)')) } },
        { name: '上证综指', type: 'line', yAxisIndex: 0, data: px, symbol: 'none', z: 4,
          lineStyle: { width: 2.0, color: BLUE },
          markArea: { silent: true, data: area } }
      ]
    }, true);
    window.addEventListener('resize', () => c.resize());
  })();

  /* ---------------- 时段表 ---------------- */
  (function table() {
    const tb = $('#scTable tbody');
    if (!tb) return;
    // 只写触发判定的读数，场景名已在上一列，不重复
    const why = e => {
      const s = SCENE[e.code];
      const bits = [`5 日净买入 ${num(e.net5_end, 0)} 亿`];
      if (e.code === 'A' || e.code === 'A2') bits.push(`指数 ${num(e.idx_ret, 2)}%`);
      if (e.code === 'A2' || e.code === 'B') bits.push(`水位 ${e.pos} 分位`);
      if (e.code === 'C' || e.code === 'D') bits.push(`融券 20 日 ${num(e.rq20_end, 2)} 亿股`);
      if (e.code === 'C') bits.push(`指数 ${num(e.idx_ret, 2)}%`);
      return `<b style="color:${s.color}">↳</b> ` + bits.join('，');
    };
    tb.innerHTML = picks.map(e => {
      const s = SCENE[e.code];
      const same = e.from === e.to;
      return `<tr>
        <td class="num mono" style="white-space:nowrap">${e.from}${same ? '' : ' ~ ' + e.to.slice(5)}</td>
        <td><span class="sc-dot" style="background:${s.color}"></span>${s.name}</td>
        <td class="num">${e.days}</td>
        <td class="num ${e.idx_ret > 0 ? 'pos' : e.idx_ret < 0 ? 'neg' : ''}">${num(e.idx_ret, 2)}%</td>
        <td class="num ${e.net5_end > 0 ? 'pos' : e.net5_end < 0 ? 'neg' : ''}">${num(e.net5_end, 0)}</td>
        <td class="num">${num(e.rq20_end, 2)}</td>
        <td class="num">${e.pos == null ? '—' : e.pos + ' 分位'}</td>
        <td style="font-size:11.5px;color:var(--muted)">${why(e)}</td>
      </tr>`;
    }).join('');
  })();

  /* ---------------- 场景卡片 ---------------- */
  (function cards() {
    const box = $('#scCards');
    if (!box) return;
    const order = ['A', 'A2', 'B', 'C', 'D', 'E'];
    box.innerHTML = order.map(k => {
      const s = SCENE[k];
      const pick = picks.find(e => e.code === k);
      const dist = (S.dist || {})[k] || 0;
      return `<section class="panel sc-card" style="border-left:4px solid ${s.color}">
        <div class="sc-card-head">
          <h2 style="font-size:16px">${s.name}<span>${dist} 天 / 近一年</span></h2>
          <code class="sc-rule">${s.rule}</code>
        </div>
        <p class="sc-card-mean">${s.mean}</p>
        <p class="sc-card-todo"><b>怎么做：</b>${s.todo}</p>
        ${pick ? `<p class="sc-card-case">近一年最长的一段：<b>${pick.from}${pick.from === pick.to ? '' : ' ~ ' + pick.to}</b>
          （${pick.days} 天，指数 ${num(pick.idx_ret, 2)}%）</p>` : ''}
      </section>`;
    }).join('');
  })();
})();
