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
        <td class="mono" style="font-size:11px">${r.trade_date_a || '—'} / ${r.trade_date_hk || '—'}${
          (r.lag_a > 3 || r.lag_hk > 3)
            ? '<span class="lagmark" title="决议日到首个交易日间隔 '
              + Math.max(r.lag_a || 0, r.lag_hk || 0) + ' 个自然日（跨长假），首日涨跌已掺入其他消息">跨长假</span>'
            : ''}</td>
      </tr>`;
    });
    evTb.innerHTML = rows.length ? rows.join('')
      : '<tr><td colspan="9" class="muted">尚无已开会议可用于统计</td></tr>';
  }

  /** newPlot 包一层：某个 trace 类型不被当前 bundle 支持时，别留一块空白 */
  function safePlot(el, traces, layout, cfg) {
    if (!el || !window.Plotly) return;
    try {
      Plotly.newPlot(el, traces, layout, cfg);
    } catch (err) {
      el.innerHTML = '<p style="padding:24px 8px;color:#878e9d;font-size:12px">'
        + '图表渲染失败：' + String(err && err.message || err).slice(0, 120) + '</p>';
    }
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
    safePlot(el, rateTraces(key, name, color), rateLayout(label, color),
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
    const cats = g.map(x => x.label + ' (n=' + x.n + ')');
    const rgba = (hex, a) => {
      const n = parseInt(hex.slice(1), 16);
      return 'rgba(' + [(n >> 16) & 255, (n >> 8) & 255, n & 255].join(',') + ',' + a + ')';
    };
    // 用箱线图而不是均值柱：样本只有 6~30 场，均值被个别离群值带偏，
    // 而中位数和四分位能说明「方向到底稳不稳」，这才是这批数据真正的信息量
    safePlot(barEl, series.map(sr => {
      const xs = [], ys = [];
      g.forEach((gr, i) => ((gr.samples || {})[sr.key] || []).forEach(v => {
        xs.push(cats[i]); ys.push(v);
      }));
      return {
        type: 'box', name: sr.name, x: xs, y: ys,
        boxpoints: 'all', jitter: 0.45, pointpos: 0,
        marker: { size: 3.5, opacity: 0.55, color: sr.color },
        line: { width: 1.2, color: sr.color },
        fillcolor: rgba(sr.color, 0.09),
        boxmean: true,
        whiskerwidth: 0.45,
        hovertemplate: '%{y:+.2f}%<extra>' + sr.name + '</extra>'
      };
    }), {
      title: {
        text: '决议后首个交易日的涨跌分布（箱＝四分位，虚线＝均值，点＝单场）',
        font: { size: 11, color: '#69707f' }, x: 0, xanchor: 'left', y: 0.98
      },
      margin: { l: 46, r: 12, t: 56, b: 30 },
      paper_bgcolor: '#fff', plot_bgcolor: '#fff',
      font: { family: '-apple-system,PingFang SC,sans-serif', size: 11, color: '#69707f' },
      boxmode: 'group', boxgap: 0.32, boxgroupgap: 0.16,
      showlegend: true,
      legend: { orientation: 'h', x: 0, y: 1.13, xanchor: 'left', yanchor: 'bottom', font: { size: 10 } },
      hoverlabel: HOVER,
      xaxis: {
        type: 'category', categoryorder: 'array', categoryarray: cats,
        tickfont: { size: 10 }, showgrid: false, zeroline: false
      },
      yaxis: {
        gridcolor: '#eef0f3', zeroline: true, zerolinecolor: '#c9cdd8',
        ticksuffix: '%', tickfont: { size: 10 }, nticks: 6
      }
    }, { responsive: true, displayModeBar: false, displaylogo: false });
  }

  const ct = $('#corrText');
  if (ct && C) {
    const lv = C.level || {};
    const lc = C.level_common || {};
    const sp = (C.event && C.event.spearman) || {};
    const cyc = C.cycles || [];
    const fmt = v => (v === null || v === undefined) ? '—' : (v > 0 ? '+' : '−') + Math.abs(v).toFixed(2);
    const pct = v => (v === null || v === undefined) ? '—'
      : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1) + '%';
    const cls = v => v === null || v === undefined ? '' : (v > 0 ? 'pos' : v < 0 ? 'neg' : '');

    ct.innerHTML = `
      <h3>相关性：三个层面，结论并不一致</h3>
      <div class="corr-metrics">
        <div><label>水平相关<br><span>同窗口 ${lc.start ? lc.start.slice(0, 7) : ''} 起，n=${lc.n || '—'}</span></label>
          <div class="row"><em>沪深300</em><b>${fmt(lc.hs300)}</b></div>
          <div class="row"><em>恒生指数</em><b>${fmt(lc.hsi)}</b></div>
          <div class="row"><em>恒生科技</em><b>${fmt(lc.hstech)}</b></div>
        </div>
        <div><label>事件相关<br><span>决议后首日 vs 本次变动，n=${(sp.hs300 || {}).n || '—'}~${(sp.hsi || {}).n || '—'}</span></label>
          <div class="row"><em>沪深300</em><b>${fmt((sp.hs300 || {}).rho)}</b></div>
          <div class="row"><em>恒生指数</em><b>${fmt((sp.hsi || {}).rho)}</b></div>
          <div class="row"><em>恒生科技</em><b>${fmt((sp.hstech || {}).rho)}</b></div>
        </div>
      </div>
      ${cyc.length ? `<table class="corr-cycles">
        <thead><tr><th>完整利率周期</th><th>幅度</th><th>沪深300</th><th>恒生</th><th>恒科</th></tr></thead>
        <tbody>${cyc.map(c => `<tr>
          <td>${c.label}<span>${c.start.slice(0, 7)} ~ ${c.end.slice(0, 7)}</span></td>
          <td class="mono">${(c.bp > 0 ? '+' : '−') + Math.abs(c.bp)} bp</td>
          <td class="num ${cls(c.hs300)}">${pct(c.hs300)}</td>
          <td class="num ${cls(c.hsi)}">${pct(c.hsi)}</td>
          <td class="num ${cls(c.hstech)}">${pct(c.hstech)}</td>
        </tr>`).join('')}</tbody>
      </table>` : ''}
      <ul class="corr-notes">
        <li><b>水平相关不能排序。</b>拉到同一窗口后最负的是<b>沪深300</b>（${fmt(lc.hs300)}），
            跟各自最长样本下的结果（${fmt((lv.hs300 || {}).r)} / ${fmt((lv.hsi || {}).r)} / ${fmt((lv.hstech || {}).r)}）排序都不一样。
            两条都是慢变量，换起止点就换结论，只能当背景。</li>
        <li><b>决议当天几乎没有效应，但均值会骗人。</b>首日涨跌与本次调整方向的秩相关接近零。
            看分布更清楚：加息组恒科<b>均值 +0.38%、中位数却是 −0.06%</b>，差别全来自少数几场大涨；
            降息组中位数 −0.66%、胜率只有 17%，是典型的「买预期卖事实」。
            <b>均值和个别峰值都不稳，判断要看中位数与四分位</b>——这也是这张图画箱线图而不是柱子的原因。</li>
        <li><b>首日怎么算。</b>决议公告在北京时间 <b>02:00（夏令时）/ 03:00（冬令时）</b>，
            早于港股 09:30 与 A 股 09:30 开盘，所以取<b>决议日之后的第一个交易日</b>——
            隔夜跳空与全天走势都算在内，不会用到公告前的价格，也不会退到第三天。
            48 场里 45 场就是次日；${(C.event.excluded || []).length
              ? C.event.excluded.join('、') + ' 跨长假（间隔超过 ' + C.event.lag_max + ' 个自然日），首日已掺入其他消息，统计时剔除'
              : '无跨长假样本'}。</li>
        <li><b>周期长度才是能说的那层。</b>降息周期里恒科弹性最大（${pct((cyc.filter(c => c.bp < 0 && c.hstech != null).pop() || {}).hstech)}），
            但加息周期里它跌得最少（${pct((cyc.find(c => c.bp > 0) || {}).hstech)}）——因为那一轮它由监管与国内基本面主导。
            方向不对称，且各只有一轮样本，别外推。</li>
      </ul>`;
  }
})();
