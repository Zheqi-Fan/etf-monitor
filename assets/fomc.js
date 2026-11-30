/* ETF 资金流监测 · FOMC 子页渲染 */
(function () {
  const F = window.FOMC_DATA;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));

  const RED = '#c7000b', GREEN = '#0d7a63', BLUE = '#000066', GOLD = '#a8890a';

  const today = new Date().toISOString().slice(0, 10);
  const cls = v => v > 0 ? 'pos' : v < 0 ? 'neg' : '';
  function num(v, d = 1, sign = true) {
    if (v === null || v === undefined || Number.isNaN(v)) return '—';
    const s = Math.abs(v).toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
    return (sign ? (v > 0 ? '+' : v < 0 ? '−' : '') : (v < 0 ? '−' : '')) + s;
  }
  const md = s => s ? s.slice(5) : '—';

  if (!F) {
    $$('.fomc-empty').forEach(e => { e.hidden = false; });
    return;
  }
  const meetings = F.meetings || [];
  const rates = F.rates || [];

  /* ---------------- KPI ---------------- */
  const cur = F.current || {};
  const next = F.meta.next;
  const dtn = F.meta.days_to_next;
  const yearNow = today.slice(0, 4);
  const thisYear = meetings.filter(m => m.end.slice(0, 4) === yearNow);
  const leftThisYear = thisYear.filter(m => m.end >= today).length;
  const lastRate = rates[rates.length - 1];

  const asof = $('#fomcAsOf');
  if (asof) asof.textContent = F.meta.generated_at || '—';

  const kp = $('#fomcKpis');
  if (kp) {
    const items = [
      { label: '当前目标区间', v: cur.level ? cur.level + '%' : '—',
        sub: cur.asof ? '自 ' + cur.asof + ' 起' : '', color: BLUE },
      { label: '最近一次决议', v: lastRate ? (lastRate.change > 0 ? '+' : '') + lastRate.change + ' bp' : '—',
        sub: lastRate ? lastRate.date + ' → ' + lastRate.level + '%' : '',
        color: lastRate && lastRate.change < 0 ? GREEN : RED },
      { label: '距下次会议', v: (dtn === null || dtn === undefined) ? '—' : dtn + ' 天',
        sub: next ? '决议日 ' + next : '', color: GOLD },
      { label: '年内剩余会议', v: leftThisYear + ' 次',
        sub: yearNow + ' 年共 ' + thisYear.length + ' 次', color: '#5b7cc4' },
    ];
    kp.innerHTML = items.map(k => `
      <div class="kpi" style="border-top:2px solid ${k.color}">
        <label>${k.label}</label>
        <div class="v">${k.v}</div>
        <div class="sub"><span>${k.sub}</span></div>
      </div>`).join('');
  }

  /* ---------------- 会议日历 ---------------- */
  const shown = meetings.filter(m => m.end.slice(0, 4) >= yearNow);
  const rng = $('#fomcRange');
  if (rng && shown.length) {
    rng.textContent = shown[0].start.slice(0, 4) + ' – ' + shown[shown.length - 1].end.slice(0, 4);
  }
  const tb = $('#fomcTable tbody');
  if (tb) {
    tb.innerHTML = shown.map(m => {
      const past = m.end < today;
      const isNext = m.end === next;
      const tag = isNext ? '<span class="tag t1">下次</span>'
        : (past ? '<span class="tag t2">已开</span>' : '<span class="tag">待开</span>');
      const links = m.statement
        ? `<a href="${m.statement}" target="_blank" rel="noopener">声明</a>`
        : '—';
      return `<tr${isNext ? ' style="background:#f4f6fd"' : ''}>
        <td>${m.start}${m.start !== m.end ? ' ~ ' + md(m.end) : ''}</td>
        <td class="mono">${m.end}</td>
        <td>${m.sep ? '<b style="color:' + GOLD + '">★</b>' : '—'}</td>
        <td>${tag}</td>
        <td class="mono">${m.minutes_release || '—'}</td>
        <td>${links}</td>
      </tr>`;
    }).join('');
  }

  /* ---------------- 事件研究 ---------------- */
  const evTb = $('#fomcEvent tbody');
  const study = F.event_study || [];
  const srng = $('#fomcStudyRange');
  if (srng && study.length) {
    srng.textContent = study[0].date.slice(0, 4) + ' – ' + study[study.length - 1].date.slice(0, 4)
      + ' · ' + study.length + ' 场';
  }

  const bp = v => {
    if (v === null || v === undefined) return '<span class="muted">—</span>';
    if (Math.abs(v) < 0.001) return '不变';
    return (v > 0 ? '+' : '−') + Math.abs(v) + ' bp';
  };

  if (evTb) {
    const rows = study.slice().reverse().map(r => {
      const usCls = r.us_change_bp > 0 ? 'pos' : r.us_change_bp < 0 ? 'neg' : 'muted';
      const cnTxt = r.cn_lpr_1y === null || r.cn_lpr_1y === undefined
        ? '<span class="muted">—</span>'
        : `${r.cn_lpr_1y.toFixed(2)}%`
          + (r.cn_between_bp === null || r.cn_between_bp === undefined
            ? ''
            : `<span class="muted" style="font-size:11px"> · ${r.cn_between_bp === 0 ? '不变'
              : (r.cn_between_bp > 0 ? '+' : '−') + Math.abs(r.cn_between_bp) + 'bp'}</span>`);
      const td = (v, d) => v === null || v === undefined
        ? '<td class="num muted">—</td>'
        : `<td class="num ${cls(v)}">${num(v, d)}%</td>`;
      return `<tr>
        <td class="mono">${r.date}</td>
        <td class="num ${usCls}">${bp(r.us_change_bp)}</td>
        <td class="mono">${r.us_level ? r.us_level + '%' : '—'}</td>
        <td class="num">${cnTxt}</td>
        ${td(r.hs300_pct, 2)}
        ${td(r.HSI, 2)}
        ${td(r.HSTECH, 2)}
        <td class="num ${cls(r.pool_flow)}">${r.pool_flow === null || r.pool_flow === undefined
          ? '—' : num(r.pool_flow, 1) + ' 亿'}</td>
        <td class="mono" style="font-size:11px">${r.trade_date_a || '—'} / ${r.trade_date_hk || '—'}</td>
      </tr>`;
    });
    evTb.innerHTML = rows.length ? rows.join('')
      : '<tr><td colspan="9" class="muted">尚无已开会议可用于统计</td></tr>';
  }

  /* ---------------- 利率与两地股市 ---------------- */
  const S = F.series;
  const C = F.corr;
  const SR = $('#fomcSeriesRange');
  if (SR && S && S.dates && S.dates.length) {
    SR.textContent = '周频 · ' + S.dates[0].slice(0, 4) + ' 起 · 共 '
      + S.dates.length + ' 周';
  }

  const PL_BTNS = [
    { count: 1, label: '1Y', step: 'year', stepmode: 'backward' },
    { count: 3, label: '3Y', step: 'year', stepmode: 'backward' },
    { count: 5, label: '5Y', step: 'year', stepmode: 'backward' },
    { step: 'all', label: '全部' }
  ];
  const HOVER = {
    bgcolor: 'rgba(0,0,45,.95)', bordercolor: 'rgba(0,0,45,.95)',
    font: { color: '#e9ecf5', size: 11, family: 'monospace' }
  };

  /** 指数（左轴）+ 联邦基金利率（右轴阶跃线）的共用骨架 */
  function rateLayout(idxName, idxColor) {
    return {
      margin: { l: 54, r: 52, t: 74, b: 46 },
      paper_bgcolor: '#fff', plot_bgcolor: '#fff',
      font: { family: '-apple-system,PingFang SC,sans-serif', size: 11, color: '#69707f' },
      hovermode: 'x unified',
      hoverlabel: HOVER,
      showlegend: true,
      legend: {
        orientation: 'h', x: 0, y: 1.02, xanchor: 'left', yanchor: 'bottom',
        font: { size: 11 }, bgcolor: 'rgba(0,0,0,0)'
      },
      xaxis: {
        type: 'date', showgrid: true, gridcolor: '#f5f6f9', zeroline: false,
        tickfont: { size: 10 },
        rangeslider: {
          visible: true, thickness: 0.07,
          bgcolor: '#f7f8fb', bordercolor: '#e6e8ef', borderwidth: 1
        },
        rangeselector: {
          buttons: PL_BTNS, x: 1, xanchor: 'right', y: 1.14, yanchor: 'bottom',
          bgcolor: '#fff', activecolor: '#e8eaf6',
          bordercolor: '#dfe2ea', borderwidth: 1,
          font: { size: 10, color: '#5a6072' }
        }
      },
      yaxis: {
        gridcolor: '#eef0f3', zeroline: false, tickfont: { size: 10 },
        title: { text: idxName, font: { size: 10, color: idxColor }, standoff: 4 }
      },
      yaxis2: {
        overlaying: 'y', side: 'right', showgrid: false, zeroline: false,
        ticksuffix: '%', tickfont: { size: 10, color: RED },
        title: { text: '联邦基金目标利率', font: { size: 10, color: RED }, standoff: 6 }
      }
    };
  }

  function rateTraces(key, name, color) {
    const idx = S[key] || [];
    // 只保留该指数有值的周，让每张图的横轴恰好覆盖自己的可得区间
    // （恒指 2017 起、沪深300 2018 起、恒生科技 2020-07 起）
    const rows = [];
    for (let i = 0; i < S.dates.length; i++) if (idx[i] != null) rows.push(i);
    return [
      {
        x: rows.map(i => S.dates[i]), y: rows.map(i => idx[i]),
        type: 'scatter', mode: 'lines', name: name,
        line: { color: color, width: 1.6 },
        hovertemplate: '%{y:,.0f}<extra>' + name + '</extra>'
      },
      {
        x: rows.map(i => S.dates[i]), y: rows.map(i => S.ffr[i]),
        type: 'scatter', mode: 'lines', name: '联邦基金利率（右轴）',
        yaxis: 'y2', line: { color: RED, width: 1.4, dash: 'dot', shape: 'hv' },
        hovertemplate: '%{y:.3f}%<extra>目标利率中点</extra>'
      }
    ];
  }

  function drawRate(el, key, name, color, label) {
    if (!el || !window.Plotly) return;
    Plotly.newPlot(el, rateTraces(key, name, color),
      rateLayout(label, color),
      { responsive: true, displayModeBar: false, displaylogo: false, doubleClick: 'reset' });
  }

  drawRate($('#chartRateA'), 'hs300', '沪深300', BLUE, '沪深300');
  drawRate($('#chartRateHSI'), 'hsi', '恒生指数', BLUE, '恒生指数');
  drawRate($('#chartRateHSTECH'), 'hstech', '恒生科技', GREEN, '恒生科技');

  /* ---------------- 相关性 ---------------- */
  const barEl = $('#chartEventBar');
  if (barEl && C && C.event) {
    const g = C.event.groups || [];
    const series = [
      { key: 'hs300', name: '沪深300', color: BLUE },
      { key: 'hsi', name: '恒生指数', color: '#5a6072' },
      { key: 'hstech', name: '恒生科技', color: GREEN }
    ];
    Plotly.newPlot(barEl, series.map(s => ({
      x: g.map(x => x.label + ' (n=' + x.n + ')'),
      y: g.map(x => x[s.key]),
      type: 'bar', name: s.name,
      marker: { color: s.color },
      hovertemplate: '%{y:+.2f}%<extra>' + s.name + '</extra>'
    })), {
      margin: { l: 46, r: 12, t: 34, b: 28 },
      paper_bgcolor: '#fff', plot_bgcolor: '#fff',
      font: { family: '-apple-system,PingFang SC,sans-serif', size: 11, color: '#69707f' },
      barmode: 'group',
      bargap: 0.35, bargroupgap: 0.12,
      showlegend: true,
      legend: { orientation: 'h', x: 0, y: 1.12, xanchor: 'left', yanchor: 'bottom', font: { size: 10 } },
      hoverlabel: HOVER,
      xaxis: { tickfont: { size: 10 }, showgrid: false, zeroline: false },
      yaxis: {
        gridcolor: '#eef0f3', zeroline: true, zerolinecolor: '#d7dae3',
        ticksuffix: '%', tickfont: { size: 10 }, nticks: 5
      }
    }, { responsive: true, displayModeBar: false, displaylogo: false });
  }

  const ct = $('#corrText');
  if (ct && C) {
    const lv = (C.level || {});
    const sp = (C.event && C.event.spearman) || {};
    const n = k => (lv[k] || {}).n;
    const r = k => {
      const v = (lv[k] || {}).r;
      return v === null || v === undefined ? '—' : (v > 0 ? '+' : '−') + Math.abs(v).toFixed(2);
    };
    const rho = k => {
      const v = (sp[k] || {}).rho;
      return v === null || v === undefined ? '—' : (v > 0 ? '+' : '−') + Math.abs(v).toFixed(2);
    };
    ct.innerHTML = `
      <h3>相关性：两个层面，结论相反</h3>
      <div class="corr-metrics">
        <div><label>水平相关<br><span>周频点位，n=${n('hs300') || '—'}</span></label>
          <div class="row"><em>沪深300</em><b>${r('hs300')}</b></div>
          <div class="row"><em>恒生指数</em><b>${r('hsi')}</b></div>
          <div class="row"><em>恒生科技</em><b>${r('hstech')}</b></div>
        </div>
        <div><label>事件相关<br><span>决议后首日 vs 本次变动，n=${(sp.hs300 || {}).n || '—'}</span></label>
          <div class="row"><em>沪深300</em><b>${rho('hs300')}</b></div>
          <div class="row"><em>恒生指数</em><b>${rho('hsi')}</b></div>
          <div class="row"><em>恒生科技</em><b>${rho('hstech')}</b></div>
        </div>
      </div>
      <ul class="corr-notes">
        <li><b>水平相关不小，但不能当因果。</b>利率与指数都是慢变量，负相关来自「加息周期 → 估值压缩」这个大背景，
            不是某天涨跌的原因。恒科系数最负，说明它对美元流动性最敏感。</li>
        <li><b>决议当天几乎没有效应。</b>首日涨跌与本次调整方向的秩相关接近零，加息 / 不变 / 降息三组的均值差也不到 0.5 个百分点——
            因为结果早被市场预期消化。</li>
        <li><b>所以怎么看这个页：</b>FOMC 影响的是折现率的长期中枢，不是日内驱动。要判断国家队有没有进场，
            仍然回到看板上的份额与超额放量。</li>
      </ul>`;
  }
})();
