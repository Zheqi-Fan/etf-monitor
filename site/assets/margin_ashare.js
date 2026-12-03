/* 全市场两融页 · 由 fetch_margin_ashare.py 生成的 margin_ashare_data.js 驱动 */
(function () {
  const D = window.MARGIN_ASHARE;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));

  const RED = '#c7000b', GREEN = '#0d7a63', BLUE = '#000066', GOLD = '#a8890a';
  // 杠杆档位的底色（很淡，只做背景提示，不抢主线的视觉重量）
  const BAND_FILL = ['rgba(13,122,99,.07)', 'rgba(0,0,102,.05)',
    'rgba(168,137,10,.10)', 'rgba(200,110,20,.10)', 'rgba(199,0,11,.11)'];
  const BAND_SOLID = ['#0d7a63', '#000066', '#a8890a', '#c86e14', '#c7000b'];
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
  const I = D.index || {}, R = D.rz || {}, R2 = D.ratio || {}, RQ = D.rq || {}, T = D.total || {};
  // 分位数与样本区间由 Python 侧一次算好（meta.pct），保证「数值」和「标注的区间」同源
  const P = M.pct || {};
  const pctOf = (k, arr, v) => (P[k] && P[k].p != null) ? P[k].p : pctile(arr, v);
  const winOf = k => (P[k] && P[k].from) ? `${P[k].from}→${P[k].to}` : '';

  /* 融券断点的幅度由 Python 侧算好（meta.rq_break），这里只负责显示，避免两处数字对不上 */
  (function rqBreak() {
    const b = M.rq_break, el = document.getElementById('mmRqBreak');
    if (!el || !b) return;
    const n = (P.rq_bal && P.rq_bal.n) || 0;
    el.textContent = `${b.peak.toFixed(0)} 亿 → ${b.trough.toFixed(0)} 亿（${b.trough_date}，`
      + `${b.drop_pct.toFixed(0)}%），是制度断点不是市场行为，跨断点比绝对水平没意义；`
      + `本页分位只取断点后 ${n} 个交易日（${winOf('rq_bal')}）。`;
  })();

  /* ---------------- 头部 ---------------- */
  // 本模块并入「拥挤度与头寸」页后，头部 id 可能缺席，逐个判空
  const set = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
  set('mmFrom', M.from || '—');
  set('mmDays', N);
  set('mmAsOf', M.asof || '—');
  set('mmCalibDate', M.asof || '—');
  set('mmHeroAsOf', M.asof || '—');

  /* ---------------- 口径标注（默认折叠，摘要只留最会误导人的几条） ---------------- */
  (function caliber() {
    const ul = $('#mmCaliber');
    if (ul && (M.caliber || []).length) {
      ul.innerHTML = M.caliber.map(c => `<li>${c}</li>`).join('');
    }
    const gist = $('#mmCalibGist');
    if (gist) {
      const q = M.net_quality || {}, e = M.etf_share || {};
      const bits = [];
      if (q.patched) bits.push(`净买入有 <b>${q.patched} 天</b>因 rzche 异常改用余额差分兜底`);
      if (e.share_pct) bits.push(`融资买入里 <b>${e.share_pct}%</b> 是 ETF/LOF，而成交额分母只含股票`);
      bits.push('融券口径在 <b>2024-07</b> 转融券暂停处断档，水平值不可跨期比');
      gist.innerHTML = `共 ${(M.caliber || []).length} 条。三个最容易踩的：` + bits.join('；') + '。';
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
    const bal = R.bal || [], net = R.net || [];
    const rmv = R2.total_over_mv || [], nover = R2.net_over_turnover || [];
    const rqb = RQ.bal || [];
    const nv = lastVal(net), rqv = lastVal(rqb);
    const items = [
      { label: '两融余额合计', v: lastVal(T.bal), unit: '亿元',
        sub: `融资 ${num(lastVal(bal), 0, false)} + 融券 ${num(lastVal(RQ.bal), 0, false)}`,
        noSign: true, color: BLUE },
      { label: '融资净买入', v: nv, unit: '亿元',
        sub: `当日流量 · ${pctOf('net', net, nv)} 分位`, period: winOf('net'),
        color: (nv || 0) >= 0 ? RED : GREEN },
      { label: '净买入 / 成交额', v: lastVal(nover), unit: '%',
        sub: `相对化 · ${pctOf('net_over_turnover', nover, lastVal(nover))} 分位`,
        period: winOf('net_over_turnover'), noSign: true, color: RED },
      { label: '两融 / 流通市值', v: lastVal(rmv), unit: '%',
        sub: `杠杆水位 · ${pctOf('total_over_mv', rmv, lastVal(rmv))} 分位`,
        period: winOf('total_over_mv'), noSign: true, color: GOLD },
      { label: '融券余额', v: rqv, unit: '亿元',
        sub: `空头存量 · ${pctOf('rq_bal', rqb, rqv) == null ? '—' : pctOf('rq_bal', rqb, rqv) + ' 分位'}`,
        period: winOf('rq_bal'), noSign: true, color: GREEN },
    ];
    kp.innerHTML = items.map(k => `
      <div class="kpi" style="border-top:2px solid ${k.color}">
        <label>${k.label}</label>
        <div class="v">${k.v === null || k.v === undefined ? '—'
          : (k.noSign ? k.v.toFixed(2) : num(k.v, 2))}<small>${k.unit}</small></div>
        <div class="sub"><span>${k.sub}</span></div>
        ${k.period ? `<div class="period">分位区间 ${k.period}</div>` : ''}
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
  // 默认 1 年；比率图要看完整区间请点「全部」（全样本 1.55~2.46%）
  // z：底部滑块当前的百分比窗口；null 表示还没拖过，回落到 state.range 的预设
  // 均线按图独立：余额图、杠杆率图、买入占比图各有自己的 MA20/MA60
  const state = { idx: 'sh', range: '1y', ma: { bal: 'ma20', mv: 'ma20', buy: 'ma20' }, z: null };
  const extraTimeCharts = [];   // 后建的时间轴图，稍后一起挂到联动组
  const SPAN = { '1y': 244, '3y': 732, 'all': null };
  function rangeZoom() {
    const span = SPAN[state.range];
    if (span == null || span >= N) return { start: 0, end: 100 };
    return { start: (1 - span / N) * 100, end: 100 };
  }
  const curZoom = () => state.z || rangeZoom();
  const maLabel = k => (state.ma[k] === 'ma60' ? 'MA60' : 'MA20');
  // 均线一律金色虚线：与余额/比率的实线区分开，又不抢指数（雾蓝）的位置
  // 均线用虚线；配色按主线的冷暖反着来——图 2 主线是深蓝，均线用金；
  // 比率图主线本身就是金，均线换成更深的暗金，读起来是"同一条线的平滑版"
  const maSeries = (arr, color, k) => ({
    name: maLabel(k), type: 'line', yAxisIndex: 0, data: arr || [],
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
  // 每张图底部一条时间滑块；inside 保留滚轮/拖拽
  const zoom = () => {
    const z = curZoom();
    return [
      { type: 'inside', xAxisIndex: [0], start: z.start, end: z.end, minValueSpan: 15 },
      {
        type: 'slider', xAxisIndex: [0], start: z.start, end: z.end,
        height: 16, bottom: 8, borderColor: 'transparent', backgroundColor: '#f5f6fa',
        fillerColor: 'rgba(0,0,102,.10)', handleStyle: { color: '#9aa3c4' },
        dataBackground: { lineStyle: { color: '#d4d8e2' }, areaStyle: { color: '#eef0f4' } },
        selectedDataBackground: { lineStyle: { color: '#8e97b8' }, areaStyle: { color: 'rgba(0,0,102,.06)' } },
        textStyle: { color: '#a0a7b4', fontSize: 10 },
        labelFormatter: v => String(v).slice(2, 7).replace('-', '/')
      }
    ];
  };

  /* ============ 图 1：融资净买入（柱）+ 指数 ============ */
  const netChart = mk($('#chartNet'), {});
  function renderNet() {
    const net = R.net || [];
    const px = idxSeries();
    const neg = net.filter(v => v != null && v < 0).length;
    netChart.setOption({
      animation: false,
      grid: { left: 56, right: 62, top: 30, bottom: 52 },
      legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 8, itemGap: 16, textStyle: text,
        data: ['融资净买入', '指数'] },
      tooltip: {
        ...tipBase, axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(0,6,40,.04)' } },
        formatter: p => {
          const k = dates.indexOf(p[0].axisValue);
          const n = net[k], x = px[k];
          return `<div style="font-family:monospace;color:#b9bfd6;margin-bottom:5px">${p[0].axisValue}</div>`
            + tipRow('融资净买入', n == null ? '—' : num(n, 2) + ' 亿', n == null ? null : (n >= 0 ? '#ffb9c2' : '#8fe0c5'))
            + tipRow('融资余额', (R.bal[k] == null) ? '—' : num(R.bal[k], 2, false) + ' 亿')
            + tipRow('指数', x == null ? '—' : x.toFixed(2));
        }
      },
      xAxis: xAxis(dates),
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

  /* ---- 场景判定：把「净买入 / 价格 / 融券 / 位置」合成一个状态 ----
     窗口刻意不同：融资与价格取 5 日（看当下脉冲，对应「先看增量」）；
     融券取 20 日——融券流量只有融资的百分之一量级，单日几千股级别的
     回补就能翻转 5 日方向（如 2026-11-27 单日 −2.48 亿股），短期不可靠。 */
  (function scene() {
    const box = $('#mmScene');
    if (!box) return;
    const net = R.net || [], rq = RQ.net || [], px = I.sh || [], rmv = R2.total_over_mv || [];
    const i = N - 1;
    if (i < 21 || net[i] == null) return;
    const sumN = (a, w) => {
      const sl = a.slice(i - w + 1, i + 1);
      return sl.some(v => v == null) ? null : sl.reduce((x, y) => x + y, 0);
    };
    const net5 = sumN(net, 5), rq20 = sumN(rq, 20);
    const pxA = px[i - 5], pxB = px[i];
    const idx5 = (pxA && pxB) ? (pxB / pxA - 1) * 100 : null;
    const pos = pctOf('total_over_mv', rmv, rmv[i]);
    if (net5 == null || idx5 == null) return;

    const up = net5 > 0, pxUp = idx5 > 0, shortUp = rq20 != null && rq20 > 0;
    let key, name, lead, todo;
    if (up && shortUp) {
      key = 'D'; name = '分歧放大';
      lead = '融资在加、融券也在加，多空同时上杠杆。';
      todo = '这不是方向信号，是波动信号——降低方向执念，优先管仓位与止损。';
    } else if (shortUp && !pxUp) {
      key = 'C'; name = '空头升温';
      lead = '融券在增、指数走弱，抛压或对冲需求抬头。';
      todo = '当风险雷达用：核对是否临近关键位置、是否有事件驱动、波动是否放大。';
    } else if (up && pxUp) {
      key = 'A'; name = '趋势增强';
      lead = '融资与指数同向向上，杠杆在助推。'
        + (rq20 != null && rq20 < 0 ? '同时融券在回补，空头在离场。' : '');
      todo = '延续性通常更好；但要盯住「净买入转负 + 指数滞涨」这个衰竭组合。';
    } else if (up && !pxUp) {
      key = 'A2'; name = '逆势加杠杆';
      const high = pos != null && pos >= 70;
      lead = high ? '融资在加、指数不涨，且杠杆水位已在历史高位。'
                  : '融资在加、指数不涨，水位不高。';
      todo = high ? '高位逆势加仓更容易变成风险——杠杆越压越重，回撤会被放大。'
                  : '低位加仓可能是提前埋伏，等反转确认再跟。';
    } else if (pos != null && pos >= 70) {
      key = 'B'; name = '降杠杆预警';
      lead = '存量还在高位，但增量已经转负。';
      todo = '典型的情绪降温信号，位置越高越要当心。';
    } else {
      key = 'E'; name = '去杠杆';
      lead = '融资净买入为负、水位不高，杠杆在收缩。';
      todo = '防守格局；等净买入与指数同时转正再谈进攻。';
    }

    const chip = (label, val, cls, note) =>
      `<div class="sc-cell"><label>${label}</label><b class="${cls || ''}">${val}</b>`
      + (note ? `<i>${note}</i>` : '') + '</div>';

    box.innerHTML = `
      <div class="sc-main">
        <span class="sc-tag">场景 ${key}</span>
        <h3>${name}</h3>
        <p class="sc-lead">${lead}</p>
      </div>
      <div class="sc-grid">
        ${chip('融资 · 5 日净买入', num(net5, 0) + ' 亿', up ? 'pos' : 'neg')}
        ${chip('价格 · 指数 5 日', (idx5 > 0 ? '+' : '') + idx5.toFixed(2) + '%', pxUp ? 'pos' : 'neg')}
        ${chip('融券 · 20 日净卖出', rq20 == null ? '—' : (rq20 > 0 ? '+' : '') + rq20.toFixed(2) + ' 亿股',
          shortUp ? 'neg' : 'pos')}
        ${chip('位置 · 杠杆水位', pos == null ? '—' : pos + ' 分位', pos >= 70 ? 'warn' : '',
          pos == null ? '' : '分位区间 ' + winOf('total_over_mv'))}
      </div>
      <p class="sc-todo"><b>怎么做：</b>${todo}</p>`;
  })();

  /* 总量图的一行读数：当前值 + 距峰值 */
  (function totalNote() {
    const el = $('#mmTotalNote');
    if (!el || T.cur == null) return;
    const drop = T.from_peak_pct;
    el.innerHTML = `当前 <b>${num(T.cur, 0, false)} 亿</b>，`
      + `距 ${T.peak_date} 的峰值 ${num(T.peak, 0, false)} 亿 `
      + `<b class="${drop < 0 ? 'neg' : 'pos'}">${drop > 0 ? '+' : ''}${drop.toFixed(1)}%</b>。`;
  })();

  /* ---- 余额读数条：余额 / 5 日变化 / 20 日变化 + 连续天数 ---- */
  (function balSegs() {
    const box = $('#mmBalSegs'), tail = $('#mmBalStreak');
    if (!box) return;
    const bal = R.bal || [], bN = bal.length, i = bN - 1;
    const d5 = i >= 5 && bal[i] != null && bal[i - 5] != null ? bal[i] - bal[i - 5] : null;
    const d20 = i >= 20 && bal[i] != null && bal[i - 20] != null ? bal[i] - bal[i - 20] : null;
    const cell = (label, v, tint) =>
      `<div class="mseg"><label>${label}</label>`
      + `<b class="${tint && v != null ? (v > 0 ? 'pos' : v < 0 ? 'neg' : '') : ''}">${num(v, 2, tint)}`
      + `<small>亿元</small></b></div>`;
    box.innerHTML = cell('融资余额', bal[i], false)
      + cell('5 日变化', d5, true) + cell('20 日变化', d20, true);

    if (!tail) return;
    let k = i, c = 0;
    while (k > 0 && bal[k] != null && bal[k - 1] != null) {
      const up = bal[k] - bal[k - 1];
      if (up === 0) break;
      if (c === 0) c = up > 0 ? 1 : -1;
      else if ((up > 0 ? 1 : -1) !== c) break;
      k--;
      if (k === 0) break;
    }
    const n = Math.abs(i - k);
    tail.textContent = n >= 2
      ? `　当前连续 ${n} 日${c > 0 ? '增加' : '减少'}。`
      : '';
  })();

  /* ============ 图 1b：两融余额合计（融资 + 融券） ============ */
  (function totalChart() {
    const el = $('#chartTotal');
    if (!el) return;
    const tb = T.bal || [];
    if (!tb.some(v => v != null)) { return; }
    const c = mk(el, {});
    function draw() {
      c.setOption({
        animation: false,
        grid: { left: 62, right: 62, top: 30, bottom: 52 },
        legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 8, itemGap: 16, textStyle: text,
          data: ['两融余额合计', '指数'] },
        tooltip: {
          ...tipBase, formatter: p => {
            const k = dates.indexOf(p[0].axisValue);
            const t = tb[k], rzv = (R.bal || [])[k], rqv = (RQ.bal || [])[k];
            const share = (t && rqv != null) ? (rqv / t * 100) : null;
            return `<div style="font-family:monospace;color:#b9bfd6;margin-bottom:5px">${p[0].axisValue}</div>`
              + tipRow('两融余额合计', t == null ? '—' : num(t, 2, false) + ' 亿')
              + tipRow('　融资余额', rzv == null ? '—' : num(rzv, 2, false) + ' 亿')
              + tipRow('　融券余额', rqv == null ? '—' : num(rqv, 2, false) + ' 亿')
              + tipRow('　融券占比', share == null ? '—' : share.toFixed(2) + '%')
              + tipRow('指数', (I.sh || [])[k] == null ? '—' : I.sh[k].toFixed(2));
          }
        },
        xAxis: xAxis(dates),
        yAxis: [yAxis('亿元'), idxAxis('点')],
        dataZoom: zoom(),
        series: [
          { name: '两融余额合计', type: 'line', yAxisIndex: 0, data: tb, symbol: 'none', z: 4,
            lineStyle: { width: 2.0, color: BLUE },
            areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: 'rgba(0,0,102,.13)' }, { offset: 1, color: 'rgba(0,0,102,0)' }]) },
            markPoint: T.peak_date ? {
              symbol: 'pin', symbolSize: 34, z: 6,
              itemStyle: { color: 'rgba(199,0,11,.82)' },
              label: { fontSize: 9, color: '#fff', formatter: '峰值' },
              data: [{ coord: [T.peak_date, T.peak], value: T.peak }]
            } : undefined },
          { name: '指数', type: 'line', yAxisIndex: 1, data: idxSeries(), symbol: 'none', z: 2,
            lineStyle: { width: 1.7, color: IDX } }
        ]
      }, true);
    }
    draw();
    extraTimeCharts.push(c);
    c.on && c.on('datazoom', () => {
      const dz = (c.getOption().dataZoom || [])[0] || {};
      if (dz.start != null) state.z = { start: dz.start, end: dz.end };
    });
  })();

  /* ============ 图 2：融资余额 + 均线 + 指数 ============ */
  const balChart = mk($('#chartBal'), {});
  function renderBal() {
    const ma = R[state.ma.bal] || [];
    balChart.setOption({
      animation: false,
      grid: { left: 62, right: 62, top: 30, bottom: 52 },
      legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 8, itemGap: 16, textStyle: text,
        data: ['融资余额', maLabel('bal'), '指数'] },
      tooltip: {
        ...tipBase, formatter: p => {
          const k = dates.indexOf(p[0].axisValue);
          return `<div style="font-family:monospace;color:#b9bfd6;margin-bottom:5px">${p[0].axisValue}</div>`
            + tipRow('融资余额', R.bal[k] == null ? '—' : num(R.bal[k], 2, false) + ' 亿')
            + tipRow(maLabel('bal'), ma[k] == null ? '—' : num(ma[k], 2, false) + ' 亿')
            + tipRow('指数', idxSeries()[k] == null ? '—' : idxSeries()[k].toFixed(2));
        }
      },
      xAxis: xAxis(dates),
      yAxis: [yAxis('亿元'), idxAxis('点')],
      dataZoom: zoom(),
      series: [
        { name: '融资余额', type: 'line', yAxisIndex: 0, data: R.bal || [], symbol: 'none', z: 4,
          lineStyle: { width: 2.0, color: BLUE },
          areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: 'rgba(0,0,102,.10)' }, { offset: 1, color: 'rgba(0,0,102,0)' }]) } },
        maSeries(ma, null, 'bal'),
        { name: '指数', type: 'line', yAxisIndex: 1, data: idxSeries(), symbol: 'none', z: 2,
          lineStyle: { width: 1.7, color: IDX, shadowColor: '#fff', shadowBlur: 3 } }
      ]
    }, true);
  }

  /* ============ 图 3/4：比率 + 指数（共用骨架） ============ */
  function ratioChart(el, dataArr, name, unit, maKey, skey) {
    const pickMa = () => ((R2.ma || {})[maKey] || {})[state.ma[skey]] || [];
    const c = mk(el, {});
    function draw() {
      const v = dataArr || [];
      const px = idxSeries();
      c.setOption({
        animation: false,
        grid: { left: 54, right: 62, top: 30, bottom: 52 },
        legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 8, itemGap: 16, textStyle: text,
          data: [name, maLabel(skey), '指数'] },
        tooltip: {
          ...tipBase, formatter: p => {
            const k = dates.indexOf(p[0].axisValue);
            const m = pickMa()[k];
            return `<div style="font-family:monospace;color:#b9bfd6;margin-bottom:5px">${p[0].axisValue}</div>`
              + tipRow(name, dataArr[k] == null ? '—' : dataArr[k].toFixed(2) + unit)
              + tipRow(maLabel(skey), m == null ? '—' : m.toFixed(2) + unit)
              + tipRow('指数', idxSeries()[k] == null ? '—' : idxSeries()[k].toFixed(2));
          }
        },
        xAxis: xAxis(dates),
        yAxis: [yAxis(unit), idxAxis('点')],
        dataZoom: zoom(),
        series: [
          { name: name, type: 'line', yAxisIndex: 0, data: v, symbol: 'none', z: 4,
            lineStyle: { width: 2.0, color: GOLD },
            areaStyle: { color: 'rgba(168,137,10,.10)' },
            endLabel: { show: true, distance: 4, fontSize: 10, color: GOLD, fontFamily: 'monospace',
              formatter: p => p.value == null ? '' : p.value.toFixed(2) } },
          maSeries(pickMa(), MA_DARK, skey),
          { name: '指数', type: 'line', yAxisIndex: 1, data: px, symbol: 'none', z: 2,
            lineStyle: { width: 1.7, color: IDX } }
        ]
      }, true);
    }
    draw();
    return { draw, inst: c };
  }
  /* ============ 图 4：两融余额 / 全A流通市值（带杠杆档位底色） ============ */
  function bandRatioChart(el, maKey) {
    // 只有 total_over_mv（全 A 口径）一种画法；此前留了个 bal_over_mv（沪市融资）分支，
    // 但图例写死「两融/流通市值」，传进去就会标错，直接收掉
    const dataArr = R2.total_over_mv || [];
    const BANDS = (R2.bands || []);
    const pickMa = () => ((R2.ma || {})[maKey] || {})[state.ma.mv] || [];
    const c = mk(el, {});
    const NAME = '两融/流通市值';

    // 横向色带：用 markArea 让档位直接铺在图上，不用来回对照图例
    const areas = BANDS.map((b, k) => ([
      { yAxis: b.lo, itemStyle: { color: BAND_FILL[k] || BAND_FILL[1] } },
      { yAxis: Math.min(b.hi, 99) },
    ]));

    function draw() {
      c.setOption({
        animation: false,
        grid: { left: 54, right: 62, top: 30, bottom: 52 },
        legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 8, itemGap: 16, textStyle: text,
          data: [NAME, maLabel('mv'), '指数'] },
        tooltip: {
          ...tipBase, formatter: p => {
            const k = dates.indexOf(p[0].axisValue);
            const m = pickMa()[k], v = dataArr[k];
            const b = v == null ? null : BANDS.find(x => v >= x.lo && v < x.hi);
            return `<div style="font-family:monospace;color:#b9bfd6;margin-bottom:5px">${p[0].axisValue}</div>`
              + tipRow(NAME, v == null ? '—' : v.toFixed(2) + '%')
              + tipRow(maLabel('mv'), m == null ? '—' : m.toFixed(2) + '%')
              + tipRow('档位', b ? b.name : '—', b ? BAND_SOLID[BANDS.indexOf(b)] : null)
              + tipRow('指数', (I.sh || [])[k] == null ? '—' : I.sh[k].toFixed(2));
          }
        },
        xAxis: xAxis(dates),
        yAxis: [yAxis('%'), idxAxis('点')],
        dataZoom: zoom(),
        series: [
          { name: NAME, type: 'line', yAxisIndex: 0, data: dataArr, symbol: 'none', z: 4,
            lineStyle: { width: 2.0, color: GOLD },
            markArea: { silent: true, data: areas },
            endLabel: { show: true, distance: 4, fontSize: 10, color: GOLD, fontFamily: 'monospace',
              formatter: p => p.value == null ? '' : p.value.toFixed(2) } },
          maSeries(pickMa(), MA_DARK, 'mv'),
          { name: '指数', type: 'line', yAxisIndex: 1, data: idxSeries(), symbol: 'none', z: 2,
            lineStyle: { width: 1.7, color: IDX } }
        ]
      }, true);
    }
    draw();
    return { draw, inst: c };
  }

  /* ---- 档位色条：把「现在在哪一格」摊开在图上 ---- */
  (function bandBar() {
    const box = $('#mmBandBar');
    const BANDS = R2.bands || [], series = R2.total_over_mv || [];
    if (!box || !BANDS.length) return;
    const v = lastVal(series);
    if (v == null) return;
    const TOP = 5.0;   // 色条右端封顶 5%（4% 以上已属极值，再往上没有分辨率意义）
    const cur = BANDS.find(b => v >= b.lo && v < b.hi) || BANDS[BANDS.length - 1];
    const segs = BANDS.map((b, k) => {
      const hi = Math.min(b.hi, TOP), w = (hi - b.lo) / TOP * 100;
      return `<span class="bb-seg" style="flex:0 0 ${w}%;background:${BAND_FILL[k]}"></span>`;
    }).join('');
    const labs = BANDS.map(b => {
      const hi = Math.min(b.hi, TOP), w = (hi - b.lo) / TOP * 100;
      return `<span class="bb-lab" style="flex:0 0 ${w}%">${b.name}</span>`;
    }).join('');
    const edge = (v - cur.lo) < 0.03 && cur.lo > 0;
    box.innerHTML = `
      <div class="bb-head">
        <b style="color:${BAND_SOLID[BANDS.indexOf(cur)]}">${v.toFixed(2)}%</b>
        <span>当前档位：<b>${cur.name}</b> · ${cur.note}</span>
        ${edge ? `<em>刚过 ${cur.lo.toFixed(1)}% 这条线</em>` : ''}
      </div>
      <div class="bb-track">${segs}</div>
      <div class="bb-labels">${labs}</div>
      <span class="bb-mark" style="left:${(Math.min(v, TOP) / TOP * 100).toFixed(2)}%"></span>`;
  })();

  const rMv = bandRatioChart($('#chartRatioMv'), 'total_over_mv');
  const rBuy = ratioChart($('#chartRatioBuy'), R2.buy_over_turnover, '融资买入/成交额', '%', 'buy_over_turnover', 'buy');
  const redrawRatioMv = rMv.draw, redrawRatioBuy = rBuy.draw;

  /* ============ 融券：空头存量与净卖出 ============ */
  (function rqChart() {
    const el = $('#chartRq');
    if (!el) return;
    const bal = RQ.bal || [], netq = RQ.net || [];
    if (!bal.some(v => v != null)) { const w = el.closest('.panel'); if (w) w.hidden = true; return; }
    const c = mk(el, {});
    function draw() {
      c.setOption({
        animation: false,
        grid: { left: 62, right: 62, top: 30, bottom: 52 },
        legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 8, itemGap: 16, textStyle: text,
          data: ['融券净卖出', '融券余额'] },
        tooltip: {
          ...tipBase, axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(0,6,40,.04)' } },
          formatter: p => {
            const k = dates.indexOf(p[0].axisValue);
            return `<div style="font-family:monospace;color:#b9bfd6;margin-bottom:5px">${p[0].axisValue}</div>`
              + tipRow('融券净卖出', netq[k] == null ? '—' : netq[k].toFixed(3) + ' 亿股',
                  netq[k] == null ? null : (netq[k] >= 0 ? '#ffb9c2' : '#8fe0c5'))
              + tipRow('融券余额', bal[k] == null ? '—' : num(bal[k], 2, false) + ' 亿');
          }
        },
        xAxis: xAxis(dates),
        yAxis: [
          { ...yAxis('亿股'), position: 'left' },
          { ...yAxis('亿元'), position: 'right', splitLine: { show: false } }
        ],
        dataZoom: zoom(),
        series: [
          { name: '融券净卖出', type: 'bar', yAxisIndex: 0, data: netq, barMaxWidth: 6, z: 3,
            itemStyle: { color: p => (p.value == null ? 'transparent'
              : (p.value >= 0 ? 'rgba(199,0,11,.68)' : 'rgba(13,122,99,.64)')) } },
          { name: '融券余额', type: 'line', yAxisIndex: 1, data: bal, symbol: 'none', z: 4,
            lineStyle: { width: 1.8, color: GREEN },
            endLabel: { show: true, distance: 4, fontSize: 10.5, color: GREEN,
              fontFamily: 'monospace', formatter: p => p.value == null ? '' : num(p.value, 0, false) } }
        ]
      }, true);
    }
    draw();
    extraTimeCharts.push(c);
    c.on && c.on('datazoom', () => {
      const dz = (c.getOption().dataZoom || [])[0] || {};
      if (dz.start != null) state.z = { start: dz.start, end: dz.end };
    });
  })();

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

  // 四张图共用同一个日期轴：拖动任一滑块时让其余三张跟着走，
  // 顺便把窗口记进 state.z，这样切 MA 重绘时不会跳回预设区间
  const timeCharts = [netChart, balChart, rMv.inst, rBuy.inst].concat(extraTimeCharts);
  if (echarts.connect) echarts.connect(timeCharts);
  timeCharts.forEach(c => c.on && c.on('datazoom', () => {
    const dz = (c.getOption().dataZoom || [])[0] || {};
    if (dz.start == null || dz.end == null) return;
    // 程序化重绘会落在预设位置上，且 echarts.connect 会把缩放同步到其它图、
    // 触发同样的 datazoom 事件——不排除掉就会把刚点亮的那颗按钮又熄灭
    if (Math.abs(dz.start - rangeZoom().start) < 0.5) return;
    state.z = { start: dz.start, end: dz.end };
    $$('#mmResetSeg button').forEach(x => x.classList.remove('on'));
  }));

  $$('#mmIdxSeg button').forEach(b => b.addEventListener('click', () => {
    $$('#mmIdxSeg button').forEach(x => x.classList.remove('on'));
    b.classList.add('on'); state.idx = b.dataset.i; renderAll();
  }));
  // 「重置区间」：清掉拖过的窗口，回到预设。原来只改了 state，没给按钮加 on，点了不变色
  $$('#mmResetSeg button').forEach(b => b.addEventListener('click', () => {
    $$('#mmResetSeg button').forEach(x => x.classList.remove('on'));
    b.classList.add('on');
    state.z = null; state.range = b.dataset.r || '1y';
    renderAll();
  }));

  // 均线按钮按图各管各的：只重绘对应的那张图
  const bindMa = (sel, key, redraw) => $$(sel + ' button').forEach(b => b.addEventListener('click', () => {
    $$(sel + ' button').forEach(x => x.classList.remove('on'));
    b.classList.add('on');
    if (state.ma[key] === b.dataset.m) return;
    state.ma[key] = b.dataset.m;
    redraw();
  }));
  bindMa('#maSegBal', 'bal', renderBal);
  bindMa('#maSegMv', 'mv', redrawRatioMv);
  bindMa('#maSegBuy', 'buy', redrawRatioBuy);

  renderAll();
  renderInd();
})();
