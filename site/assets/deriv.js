/* ETF 资金流监测 · 衍生品子页渲染（基差 / 拥挤度） */
(function () {
  const D = window.DERIV_DATA;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));

  const RED = '#c4262c', GREEN = '#0d7a63', BLUE = '#000066', GOLD = '#a8890a';
  const PROD_COLOR = { IF: '#000066', IH: '#1a1ab8', IC: '#5b7cc4', IM: '#0d7a63' };
  const PROD_NAME = { IF: 'IF 沪深300', IH: 'IH 上证50', IC: 'IC 中证500', IM: 'IM 中证1000' };
  const text = { color: '#69707f', fontSize: 11, fontFamily: '-apple-system,PingFang SC,sans-serif' };
  const grid = { left: 56, right: 20, top: 34, bottom: 30 };
  const tipBase = { trigger: 'axis', backgroundColor: 'rgba(0,0,45,.95)', borderWidth: 0, textStyle: { color: '#e9ecf5', fontSize: 12 } };
  const axisX = dates => ({
    type: 'category', data: dates, boundaryGap: false, axisTick: { show: false },
    axisLine: { lineStyle: { color: '#e2e4e9' } },
    axisLabel: { ...text, formatter: v => String(v).slice(2, 7).replace('-', '/'), hideOverlap: true },
  });
  // 底部时间滑块：与两融页保持同一套外观（默认窗口约 1 年）
  const sliderZoom = (n, span = 244) => {
    const start = n > span ? (1 - span / n) * 100 : 0;
    return [
      { type: 'inside', xAxisIndex: [0], start, end: 100, minValueSpan: 15 },
      { type: 'slider', xAxisIndex: [0], start, end: 100,
        height: 16, bottom: 8, borderColor: 'transparent', backgroundColor: '#f5f6fa',
        fillerColor: 'rgba(0,0,102,.10)', handleStyle: { color: '#9aa3c4' },
        dataBackground: { lineStyle: { color: '#d4d8e2' }, areaStyle: { color: '#eef0f4' } },
        selectedDataBackground: { lineStyle: { color: '#8e97b8' }, areaStyle: { color: 'rgba(0,0,102,.06)' } },
        textStyle: { color: '#a0a7b4', fontSize: 10 },
        labelFormatter: v => String(v).slice(2, 7).replace('-', '/') }
    ];
  };
  const axisY = (name) => ({
    type: 'value', name, nameTextStyle: { ...text, fontSize: 10, color: '#a0a7b4' },
    splitLine: { lineStyle: { color: '#eef0f3' } }, axisLabel: text,
    axisLine: { show: false }, axisTick: { show: false },
  });

  function num(v, d = 2, sign = true) {
    if (v === null || v === undefined || Number.isNaN(v)) return '—';
    const s = Math.abs(v).toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
    return (sign ? (v > 0 ? '+' : v < 0 ? '−' : '') : (v < 0 ? '−' : '')) + s;
  }
  const cls = v => v > 0 ? 'pos' : v < 0 ? 'neg' : '';

  function mk(id, opt) {
    const el = $(id);
    if (!el) return null;
    const c = echarts.init(el, null, { renderer: 'canvas' });
    if (opt) c.setOption(opt);
    window.addEventListener('resize', () => c.resize());
    return c;
  }

  if (!D) {
    $$('.deriv-empty').forEach(e => { e.hidden = false; });
    return;
  }

  /* ==================== 基差页 ==================== */
  function renderBasis() {
    const head = $('#basisAsOf');
    if (!head) return;
    const L = D.latest_basis || {};
    head.textContent = D.meta.end || '—';

    // KPI
    const kp = $('#basisKpis');
    if (kp) {
      const spread = D.spread_im_if ? D.spread_im_if[D.spread_im_if.length - 1] : null;
      const items = Object.keys(L).map(p => ({
        label: PROD_NAME[p] || p,
        v: L[p].basis_ann, unit: '%',
        sub: `基差 ${num(L[p].basis_pct, 2)}% · 剩 ${L[p].dte} 天`,
        color: PROD_COLOR[p],
      }));
      items.push({ label: 'IM − IF 价差', v: spread, unit: 'pct', sub: '小盘相对大盘对冲成本', color: GOLD });
      kp.innerHTML = items.map(k => `
        <div class="kpi" style="border-top:2px solid ${k.color}">
          <label>${k.label}<span class="mono" style="color:var(--faint)">${k.unit}</span></label>
          <div class="v ${cls(k.v)}">${num(k.v, 2)}</div>
          <div class="sub"><span>${k.sub}</span></div>
        </div>`).join('');
    }

    // 主图：四个品种年化基差
    const prods = Object.keys(D.basis);
    const c1 = mk('#chartBasis', {
      animation: false,
      grid,
      legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 8, itemGap: 14, textStyle: text,
        data: prods.map(p => PROD_NAME[p] || p) },
      tooltip: { ...tipBase, valueFormatter: v => v === null ? '—' : num(v, 2) + '%' },
      xAxis: axisX(D.dates),
      yAxis: axisY('年化基差 %'),
      series: prods.map(p => ({
        name: PROD_NAME[p] || p, type: 'line', data: D.basis[p].ann, symbol: 'none',
        lineStyle: { width: 1.7, color: PROD_COLOR[p] },
        emphasis: { focus: 'series' },
      })),
    });
    if (c1) c1.setOption({
      series: prods.map(p => ({ markLine: p === prods[0] ? {
        silent: true, symbol: 'none', lineStyle: { color: 'rgba(0,6,40,.25)', type: 'dashed' },
        label: { show: false }, data: [{ yAxis: 0 }],
      } : undefined })),
    });

    // IM − IF
    mk('#chartSpread', {
      animation: false,
      grid,
      tooltip: { ...tipBase, valueFormatter: v => v === null ? '—' : num(v, 2) + ' pct' },
      xAxis: axisX(D.dates),
      yAxis: axisY('IM − IF 年化基差差 %'),
      series: [{
        name: 'IM − IF', type: 'line', data: D.spread_im_if || [], symbol: 'none',
        lineStyle: { width: 1.7, color: GOLD },
        areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
          { offset: 0, color: 'rgba(168,137,10,.22)' }, { offset: 1, color: 'rgba(168,137,10,0)' }]) },
        markLine: { silent: true, symbol: 'none', lineStyle: { color: 'rgba(0,6,40,.25)' },
          label: { show: false }, data: [{ yAxis: 0 }] },
      }],
    });

    // 期限结构：主力 vs 次主力
    const cats = Object.keys(L);
    mk('#chartTerm', {
      animation: false,
      grid: { ...grid, top: 40 },
      legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 8, textStyle: text, data: ['主力合约', '次主力合约'] },
      tooltip: { ...tipBase, valueFormatter: v => num(v, 2) + '%' },
      xAxis: { type: 'category', data: cats, axisTick: { show: false },
        axisLine: { lineStyle: { color: '#e2e4e9' } }, axisLabel: text },
      yAxis: axisY('年化基差 %'),
      series: [
        { name: '主力合约', type: 'bar', barMaxWidth: 26,
          data: cats.map(p => ({ value: L[p].basis_ann, itemStyle: { color: PROD_COLOR[p] } })),
          label: { show: true, position: 'top', formatter: p => num(p.value, 2), color: '#69707f', fontSize: 10 } },
        { name: '次主力合约', type: 'bar', barMaxWidth: 26,
          data: cats.map(p => L[p].next_ann),
          itemStyle: { color: 'rgba(105,112,127,.45)' }, borderRadius: [3, 3, 0, 0] },
      ],
    });

    // 快照表
    const tb = $('#basisTable tbody');
    if (tb) {
      tb.innerHTML = cats.map(p => {
        const x = L[p];
        return `<tr>
          <td><b>${p}</b></td>
          <td>${PROD_NAME[p].split(' ')[1]}</td>
          <td class="mono">${x.code || '—'}</td>
          <td class="num">${x.dte}</td>
          <td class="num ${cls(x.basis_pct)}">${num(x.basis_pct, 2)}%</td>
          <td class="num ${cls(x.basis_ann)}">${num(x.basis_ann, 2)}%</td>
          <td class="num ${cls(x.next_ann)}">${num(x.next_ann, 2)}%</td>
          <td class="num">${x.oi === null ? '—' : Math.round(x.oi).toLocaleString('zh-CN')}</td>
        </tr>`;
      }).join('');
    }
  }

  /* ==================== 拥挤度页 ==================== */
  function renderCrowding() {
    const C = D.crowding;
    const head = $('#crowdAsOf');
    if (!head) return;
    if (!C) { $$('.crowd-missing').forEach(e => { e.hidden = false; }); return; }
    head.textContent = C.asof || '—';

    // 本页三块数据的发布节奏不同，逐块标注各自的实际数据日
    const mktAsOf = (C.mkt_dates && C.mkt_dates.length) ? C.mkt_dates[C.mkt_dates.length - 1] : null;
    const derivAsOf = (D.meta && D.meta.end) || null;
    const set = (id, v) => { const e = $(id); if (e) e.textContent = v || '—'; };
    // 覆盖只数：缺 ETF 时合计会偏小，必须让读者看得见
    const cov = (C.expect && C.n_etf != null)
      ? ` <em class="${C.n_etf < C.expect ? 'warn' : ''}">${C.n_etf}/${C.expect} 只</em>` : '';
    const setHtml = (id, v) => { const e = $(id); if (e) e.innerHTML = v; };
    set('#crowdDate', C.asof);
    setHtml('#crowdCov', cov || '—');
    set('#oiAsOf', derivAsOf);
    set('#heroMktAsOf', mktAsOf);
    set('#heroDerivAsOf', derivAsOf);

    const i = C.dates.length - 1;
    const rz = C.rz[i], rq = C.rq[i], pct = C.rz_pct[i];
    const oiTotal = (D.basis.IF ? 0 : 0) +
      ['IF', 'IH', 'IC', 'IM'].reduce((s, p) => s + ((D.basis[p] && D.basis[p].oi[i]) || 0), 0);

    // ---------- 近 5 个交易日趋势总结 ----------
    (function renderSummary() {
      const el = $('#crowdSummary');
      if (!el) return;
      const j = Math.max(0, i - 5);
      const d = (arr, r = 2) => (arr[j] == null || arr[i] == null) ? null : +(arr[i] - arr[j]).toFixed(r);
      const drz = d(C.rz, 1), drq = d(C.rq, 1), dpct = d(C.rz_pct, 2), dmkt = d(C.mkt_rz, 0);
      const pRz = (C.rz[j] ? (C.rz[i] / C.rz[j] - 1) * 100 : null);

      // 四个品种持仓合计（任缺一项则当天记为缺失）
      const oiTot = D.dates.map((_, k) => {
        let sum = 0;
        for (const p of ['IF', 'IH', 'IC', 'IM']) {
          const arr = (D.basis[p] || {}).oi;
          if (!arr || arr[k] == null) return null;
          sum += arr[k];
        }
        return sum;
      });
      const doi = (oiTot[j] == null || oiTot[i] == null) ? null : oiTot[i] - oiTot[j];

      const bp = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2);
      const cls = v => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');

      // 结论：融资余额方向 × 融资占规模方向
      let lead;
      if (drz > 0 && dpct > 0) lead = '核心池杠杆在加码，且融资占规模同步抬升，<b class="neg">拥挤度在上升</b>。';
      else if (drz > 0 && dpct <= 0) lead = '融资余额在增加，但融资占规模没升——<b>增量被规模增长稀释了，不算变拥挤</b>。';
      else if (drz <= 0 && dpct < 0) lead = '核心池杠杆在撤，融资占规模同步回落，<b class="pos">拥挤度在缓解</b>。';
      else lead = '融资余额在减少，但融资占规模被动抬升——<b class="neg">规模缩得比融资更快</b>。';

      if (drz > 0 && drq > 0) lead += '融资与融券同时增加，多空都在加杠杆，分歧在放大。';
      else if (drz < 0 && drq > 0) lead += '融资在减、融券在增，是单边去杠杆的形态。';

      if (dmkt != null && Math.sign(dmkt) !== Math.sign(drz)) {
        lead += '全市场融资余额与核心池方向相反，说明这不是全市场行为，而是核心池特有的。';
      }

      const parts = [
        `核心池融资余额 <b class="${cls(drz).trim()}">${num(drz, 1)} 亿`
          + (pRz == null ? '' : `，${num(pRz, 1)}%`) + `</b> 至 ${num(C.rz[i], 1, false)} 亿`,
        `融资/规模 <b class="${cls(dpct).trim()}">${bp(dpct)}pp</b> 至 ${num(C.rz_pct[i], 2, false)}%`,
        `融券余额 <b class="${cls(drq).trim()}">${num(drq, 1)} 亿</b>`,
      ];
      if (dmkt != null) parts.push(`全市场融资余额 <b class="${cls(dmkt).trim()}">${num(dmkt, 0)} 亿</b>`);
      if (doi != null) parts.push(`期货主力持仓 <b class="${cls(doi).trim()}">${num(doi / 1e4, 1)} 万手</b>`);

      el.innerHTML = `<b>${lead}</b><span style="display:block;margin-top:6px;opacity:.82">这 5 个交易日：`
        + parts.join('，') + '。</span>';

      const note = $('#crowdSummaryNote');
      if (note) note.textContent = `${C.dates[j]} → ${C.dates[i]} · T+1 口径`;
    })();

    // 核心池的「余额绝对值」信息量很低（207 亿 vs 全市场 22,023 亿），
    // 换成三个可以横向比较的比率 + 一个对冲盘规模
    const kp = $('#crowdKpis');
    if (kp) {
      const etfs = C.etfs || [];
      const sumAum = etfs.reduce((a, x) => a + (x.aum || 0), 0);
      const sumRq = etfs.reduce((a, x) => a + (x.rq || 0), 0);
      const rqPct = sumAum ? sumRq / sumAum * 100 : null;
      const szPct = sumAum
        ? etfs.reduce((a, x) => a + ((x.f20pct || 0) * (x.aum || 0)) / 100, 0) / sumAum * 100
        : null;
      const items = [
        { label: '融资余额 / 核心池规模', v: pct, unit: '%', sub: '杠杆多头占盘子 · 越高越拥挤', color: RED },
        { label: '融券余额 / 核心池规模', v: rqPct, unit: '%', sub: '反向盘占盘子', color: GREEN },
        { label: '20 日净申购 / 核心池规模', v: szPct, unit: '%', sub: '长钱进场强度', color: '#5b7cc4' },
        { label: '期货主力持仓量', v: oiTotal, unit: '手', sub: '4 品种合计，对冲盘规模', color: BLUE },
      ];
      kp.innerHTML = items.map(k => `
        <div class="kpi" style="border-top:2px solid ${k.color}">
          <label>${k.label}<span class="mono" style="color:var(--faint)">${k.unit}</span></label>
          <div class="v">${k.unit === '手' ? Math.round(k.v || 0).toLocaleString('zh-CN') : num(k.v, k.unit === '%' ? 2 : 1, false)}</div>
          <div class="sub"><span>${k.sub}</span></div>
        </div>`).join('');
    }

    // 期货持仓量：默认近 1 年，下方滑块可调到全样本
    mk('#chartOi', {
      animation: false,
      grid: { ...grid, bottom: 52 },
      legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 8, itemGap: 14, textStyle: text,
        data: ['IF', 'IH', 'IC', 'IM'].map(p => PROD_NAME[p]) },
      tooltip: { ...tipBase, valueFormatter: v => v === null ? '—' : Math.round(v).toLocaleString('zh-CN') },
      xAxis: axisX(D.dates),
      yAxis: axisY('手'),
      dataZoom: sliderZoom(D.dates.length),
      series: ['IF', 'IH', 'IC', 'IM'].filter(p => D.basis[p]).map(p => ({
        name: PROD_NAME[p], type: 'line', data: D.basis[p].oi, symbol: 'none',
        lineStyle: { width: 1.6, color: PROD_COLOR[p] },
      })),
    });

    /* ---- 融资余额变化：监控窗（指标条 + 日变化柱） ---- */
    // 市场两融（交易所口径）与核心池 margin_detail 入库时间不同步，
    // 有独立日期轴时优先用它，否则监控窗会被逐只 ETF 的进度截断。
    const mktDates = (C.mkt_dates && C.mkt_only && C.mkt_only.length === C.mkt_dates.length)
      ? C.mkt_dates : C.dates;
    const mkt = (C.mkt_only && C.mkt_only.length === mktDates.length) ? C.mkt_only : (C.mkt_rz || []);
    const mktN = mkt.length;
    const dMkt = mkt.map((v, k) => (k === 0 || v == null || mkt[k - 1] == null)
      ? null : +(v - mkt[k - 1]).toFixed(2));
    const mktOk = mktN >= 2 && mkt.some(v => v != null);

    function mktSegsHtml() {
      if (!mktOk) {
        return '<div class="mseg"><label>融资余额</label><b>—</b></div>'
          + '<div class="mseg"><label>5 日变化</label><b>—</b></div>'
          + '<div class="mseg"><label>20 日变化</label><b>—</b></div>';
      }
      const i = mktN - 1;
      const d5 = i >= 5 ? mkt[i] - mkt[i - 5] : null;
      const d20 = i >= 20 ? mkt[i] - mkt[i - 20] : null;
      // 余额是存量，不染涨跌色；变化量才用红绿
      const cell = (label, v, tint) =>
        `<div class="mseg"><label>${label}</label>`
        + `<b class="${tint && v != null ? cls(v) : ''}">${num(v, 2, tint)}`
        + `<small>亿元</small></b></div>`;
      return cell('融资余额', mkt[i], false) + cell('5 日变化', d5, true) + cell('20 日变化', d20, true);
    }

    function mktStreakTxt() {
      if (!mktOk) return '全市场两融数据缺失';
      const last = dMkt[mktN - 1];
      if (last == null) return '较前一交易日无数据';
      if (last === 0) return '与上一交易日持平';
      const up = last > 0;
      let k = mktN - 1, c = 0;
      while (k >= 0 && dMkt[k] != null && (dMkt[k] > 0) === up && dMkt[k] !== 0) { c++; k--; }
      const tail = (mktN - 1 >= 20 && mkt[mktN - 21] != null)
        ? `　·　20 日累计 ${num(mkt[mktN - 1] - mkt[mktN - 21], 0)} 亿元` : '';
      return `连续${up ? '增加' : '减少'} ${c} 日${tail}`;
    }

    const segsEl = $('#mktSegs');
    if (segsEl) segsEl.innerHTML = mktSegsHtml();
    const asofEl = $('#mktAsOf');
    if (asofEl) asofEl.textContent = mktOk ? mktDates[mktN - 1] : '—';
    const streakEl = $('#mktStreak');
    if (streakEl) streakEl.textContent = mktStreakTxt();

    const readout = (k, pinned) => {
      const el = $('#mktReadout');
      if (!el || !mktOk) return null;
      const d = dMkt[k];
      el.innerHTML = `<time>${mktDates[k]}</time><span>余额日变化</span>`
        + `<b class="${d == null ? '' : cls(d)}">${d == null ? '—' : num(d, 2) + ' 亿元'}</b>`;
      return d;
    };

    if (mktOk && $('#chartMarket')) {
      // 底部滑块取代原来的「近1月/近3月」，默认仍是近 1 月
      const mktState = { z: { start: Math.max(0, (1 - 21 / mktN) * 100), end: 100 } };
      const inst = mk('#chartMarket');

      function drawMkt() {
        const z = mktState.z;
        const absMax = Math.max(1, ...dMkt.filter(v => v !== null).map(Math.abs));

        inst.setOption({
          animation: false,
          grid: { left: 62, right: 18, top: 30, bottom: 46 },
          tooltip: {
            ...tipBase,
            formatter: p => {
              const k = p[0].dataIndex;
              const d = dMkt[k];
              return `<div style="font-family:monospace;color:#b9bfd6;margin-bottom:5px">${mktDates[k]}</div>`
                + `<div style="display:flex;justify-content:space-between;gap:22px"><span>余额日变化</span>`
                + `<b style="font-family:monospace;color:${d >= 0 ? '#ffb9c2' : '#8fe0c5'}">${d == null ? '—' : num(d, 2) + ' 亿元'}</b></div>`
                + `<div style="display:flex;justify-content:space-between;gap:22px"><span>融资余额</span>`
                + `<b style="font-family:monospace">${mkt[k] == null ? '—' : num(mkt[k], 2, false) + ' 亿元'}</b></div>`;
            }
          },
          xAxis: {
            type: 'category', data: mktDates, boundaryGap: true,
            axisTick: { show: false }, axisLine: { lineStyle: { color: '#e2e4e9' } },
            axisLabel: {
              ...text, hideOverlap: true,
              formatter: v => String(v).slice(5).replace('-', '/')
            }
          },
          yAxis: {
            type: 'value', name: '余额日变化 · 亿元', nameLocation: 'end', nameGap: 12,
            nameTextStyle: { ...text, fontSize: 10, color: '#a0a7b4', align: 'left' },
            min: -absMax * 1.08, max: absMax * 1.08,
            splitNumber: 4, splitLine: { lineStyle: { color: '#eef0f3' } },
            axisLabel: { ...text, fontSize: 10, formatter: v => v === 0 ? '0' : v.toFixed(0) },
            axisLine: { show: false }, axisTick: { show: false }
          },
          dataZoom: [
            { type: 'inside', xAxisIndex: [0], start: z.start, end: z.end, minValueSpan: 10 },
            { type: 'slider', xAxisIndex: [0], start: z.start, end: z.end,
              height: 14, bottom: 6, borderColor: 'transparent', backgroundColor: '#f5f6fa',
              fillerColor: 'rgba(0,0,102,.10)', handleStyle: { color: '#9aa3c4' },
              dataBackground: { lineStyle: { color: '#d4d8e2' }, areaStyle: { color: '#eef0f4' } },
              textStyle: { color: '#a0a7b4', fontSize: 10 },
              labelFormatter: v => String(v).slice(5).replace('-', '/') }
          ],
          series: [{
            name: '余额日变化', type: 'bar', data: dMkt, barMaxWidth: 6,
            itemStyle: {
              color: p => (p.value >= 0 ? 'rgba(199,0,11,.78)' : 'rgba(13,122,99,.72)'),
              borderRadius: 1
            },
            markLine: {
              silent: true, symbol: 'none', animation: false,
              lineStyle: { color: '#b9bfd6', type: 'dashed', width: 1 },
              label: { show: false }, data: [{ yAxis: 0 }]
            }
          }]
        }, true);
        readout(mktN - 1);
      }

      inst.on('mouseover', p => { readout(p.dataIndex); });
      inst.on('globalout', () => readout(mktN - 1));
      inst.on('datazoom', () => {
        const dz = (inst.getOption().dataZoom || [])[0] || {};
        if (dz.start != null) mktState.z = { start: dz.start, end: dz.end };
      });
      drawMkt();
    }

    // 分 ETF 头寸：按大小盘折叠，默认收起（20 行平铺太占篇幅）
    const box = $('#crowdFams');
    if (box) {
      const BUCKETS = [
        { key: 'large', name: '大盘', note: '沪深300 · 上证50 · 中证A500',
          fams: ['沪深300', '上证50', '中证A500'] },
        { key: 'small', name: '中小盘', note: '中证500 · 中证1000 · 中证2000 · 创业板 · 科创50',
          fams: ['中证500', '中证1000', '中证2000', '创业板', '科创50'] },
      ];
      const rows = C.etfs || [];
      const rowHtml = x => `<tr>
        <td><span class="code">${x.code}</span></td>
        <td><span class="etf-name">${x.name}</span></td>
        <td class="num">${num(x.aum, 0, false)}</td>
        <td class="num ${cls(x.rz)}">${num(x.rz, 1, false)}</td>
        <td class="num ${x.rz_pct >= 5 ? 'pos' : ''}">${x.rz_pct === null ? '—' : num(x.rz_pct, 2, false) + '%'}</td>
        <td class="num ${cls(x.rq)}">${num(x.rq, 2, false)}</td>
        <td class="num">${x.rq && x.aum ? (x.rq / x.aum * 100).toFixed(2) + '%' : '—'}</td>
        <td class="num ${cls(x.f20pct)}">${x.f20pct === null ? '—' : num(x.f20pct, 1) + '%'}</td>
      </tr>`;

      box.innerHTML = BUCKETS.map(b => {
        const xs = rows.filter(x => b.fams.includes(x.family))
          .sort((p, q) => (q.rz || 0) - (p.rz || 0));
        if (!xs.length) return '';
        const aum = xs.reduce((a, x) => a + (x.aum || 0), 0);
        const rz = xs.reduce((a, x) => a + (x.rz || 0), 0);
        const rq = xs.reduce((a, x) => a + (x.rq || 0), 0);
        const pct = aum ? rz / aum * 100 : null;
        return `<div class="fam" data-b="${b.key}">
          <button class="fam-head" type="button" aria-expanded="false">
            <span class="fam-title"><span class="fam-caret">&#9660;</span>${b.name}
              <em>${b.note}</em><em>${xs.length} 只</em></span>
            <span class="fam-metrics">
              <span class="fam-cell"><label>规模</label><b>${num(aum, 0, false)}</b></span>
              <span class="fam-cell"><label>融资余额</label><b>${num(rz, 1, false)}</b></span>
              <span class="fam-cell"><label>融资/规模</label><b class="${pct >= 2 ? 'hi' : ''}">${pct === null ? '—' : pct.toFixed(2) + '%'}</b></span>
              <span class="fam-cell"><label>融券余额</label><b>${num(rq, 2, false)}</b></span>
            </span>
          </button>
          <div class="fam-body" hidden>
            <div class="table-wrap">
              <table>
                <thead><tr>
                  <th>代码</th><th>名称</th><th>规模</th><th>融资余额</th>
                  <th>融资/规模</th><th>融券余额</th><th>融券/规模</th><th>20日/规模</th>
                </tr></thead>
                <tbody>${xs.map(rowHtml).join('')}</tbody>
              </table>
            </div>
          </div>
        </div>`;
      }).join('');

      box.addEventListener('click', e => {
        const head = e.target.closest('.fam-head');
        if (!head) return;
        const f = head.parentElement;
        const open = f.classList.toggle('open');
        head.setAttribute('aria-expanded', open ? 'true' : 'false');
        const body = f.querySelector('.fam-body');
        if (body) body.hidden = !open;
      });
    }
  }

  renderBasis();
  renderCrowding();
})();
