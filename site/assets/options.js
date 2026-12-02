/* 期权隐含矩页 · 由 fetch_options.py 生成的 options_data.js 驱动 */
(function () {
  const D = window.OPTIONS_DATA;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));

  const RED = '#c7000b', GREEN = '#0d7a63', BLUE = '#000066', GOLD = '#a8890a';
  const BUCKET_NAME = { near: '近月', mid: '次月', far: '季月' };
  const GREY = '#b3b9c6';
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
  const cls = v => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
  const clean = a => (a || []).filter(x => x !== null && x !== undefined);
  const pctile = (arr, v) => {
    const a = clean(arr);
    if (!a.length || v === null || v === undefined) return null;
    return Math.round(a.filter(x => x < v).length / a.length * 100);
  };
  const quantile = (arr, p) => {
    const a = clean(arr).slice().sort((x, y) => x - y);
    if (!a.length) return null;
    const i = (a.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
    return lo === hi ? a[lo] : a[lo] + (a[hi] - a[lo]) * (i - lo);
  };

  if (!D) {
    $$('.opt-empty').forEach(e => { e.hidden = false; });
    return;
  }

  const dates = D.dates || [];
  const N = dates.length;
  const under = D.underlyings || [];
  const current = under.find(u => u.primary) || under[0];

  /* ---------------- 头部 ---------------- */
  $('#optFrom').textContent = (D.meta && D.meta.from) || '—';
  $('#optDays').textContent = N;
  $('#optAsOf').textContent = (D.meta && D.meta.asof) || '—';
  $('#optTblDate').textContent = (D.meta && D.meta.asof) || '—';

  const series = (u, b, col) => (u[b] && u[b][col]) || [];
  const lastVal = a => { for (let i = a.length - 1; i >= 0; i--) if (a[i] !== null && a[i] !== undefined) return a[i]; return null; };
  const prevVal = (a, back) => {
    let seen = 0;
    for (let i = a.length - 1; i >= 0; i--) {
      if (a[i] === null || a[i] === undefined) continue;
      if (seen === back) return a[i];
      seen++;
    }
    return null;
  };

  /* ---------------- KPI ---------------- */
  (function renderKpis() {
    const kp = $('#optKpis');
    if (!kp) return;
    const rrNear = series(current, 'near', 'rr25');
    const cur = lastVal(rrNear);
    const ago20 = prevVal(rrNear, 20);
    const chg20 = (cur !== null && ago20 !== null) ? cur - ago20 : null;
    const pct = pctile(rrNear, cur);
    const k2 = under.find(u => !u.primary);
    const k2rr = k2 ? lastVal(series(k2, 'near', 'rr25')) : null;
    const k2iv = k2 ? lastVal(series(k2, 'near', 'atm_iv')) : null;

    const items = [
      { label: '25Δ 风险逆转（近月）', v: cur, unit: 'pp', sub: '正值＝左尾更贵',
        color: cur === null ? BLUE : (cur >= 0 ? RED : GREEN) },
      { label: 'ATM 隐含波动率', v: lastVal(series(current, 'near', 'atm_iv')), unit: '%',
        sub: '年化 · 近月', color: BLUE, noSign: true },
      { label: 'RR25 · 近 20 日变化', v: chg20, unit: 'pp',
        sub: (cur !== null && ago20 !== null) ? `20 日前 ${num(ago20, 2)} → ${num(cur, 2)}` : '数据不足',
        color: chg20 === null ? BLUE : (chg20 >= 0 ? RED : GREEN) },
      { label: 'RR25 历史分位', v: pct, unit: '%',
        sub: `样本 ${clean(rrNear).length} 天`, color: GOLD, noSign: true },
    ];
    if (k2) items.push({
      label: k2.name + ' RR25', v: k2rr, unit: 'pp',
      sub: '同档 ATM ' + (k2iv === null ? '—' : k2iv + '%'),
      color: k2rr === null ? BLUE : (k2rr >= 0 ? RED : GREEN)
    });

    kp.innerHTML = items.map(k => `
      <div class="kpi" style="border-top:2px solid ${k.color}">
        <label>${k.label}</label>
        <div class="v">${k.v === null || k.v === undefined ? '—'
          : (k.noSign ? k.v.toFixed(2) : num(k.v, 2))}<small>${k.unit}</small></div>
        <div class="sub"><span>${k.sub}</span></div>
      </div>`).join('');
  })();

  /* ---------------- 结论 ---------------- */
  (function summary() {
    const el = $('#optSummary'), note = $('#optSummaryNote');
    if (!el) return;
    const rr = series(current, 'near', 'rr25');
    const cur = lastVal(rr), p = pctile(rr, cur), ago20 = prevVal(rr, 20);
    const chg = (cur !== null && ago20 !== null) ? cur - ago20 : null;
    const iv = lastVal(series(current, 'near', 'atm_iv'));
    if (cur === null) { el.textContent = '期权读数不足'; return; }

    let txt = `${current.name} 近月 <b>RR25 ${num(cur, 2)}pp</b>`;
    txt += p === null ? '' : `，位于样本 <b>${p}% 分位</b>`;
    txt += chg === null ? '' : `，近 20 日${chg >= 0 ? '走阔' : '压缩'} <b>${Math.abs(chg).toFixed(2)}pp</b>`;
    txt += `；ATM 波动率 <b>${iv === null ? '—' : iv + '%'}</b>。`;
    if (p !== null && p <= 25) txt += ' <b>下行保护相对便宜</b>，是买保护的窗口。';
    else if (p !== null && p >= 75) txt += ' <b>保护已被定价得很贵</b>，卖保护赔率更高但风险大。';
    else txt += ' 偏度处于中性区间。';
    if (cur < 0) txt += ' <b>右尾贵于左尾</b>——追涨情绪主导，与美股常态相反。';
    el.innerHTML = txt;
    if (note) note.textContent = `${current.code} · 近月 · ${(D.meta && D.meta.asof) || ''}`;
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
  const state = { u: current.code, range: 'all' };
  const RANGE = { '3m': 63, '6m': 126, 'all': 0 };
  const i0Of = () => { const n = RANGE[state.range]; return n ? Math.max(0, N - n) : 0; };
  const getU = () => under.find(u => u.code === state.u) || current;
  const zoom = () => [{ type: 'inside', xAxisIndex: [0], start: 0, end: 100 }];
  const xAxis = ds => ({
    type: 'category', data: ds, boundaryGap: false, axisTick: { show: false },
    axisLine: { lineStyle: { color: '#e2e4e9' } },
    axisLabel: { ...text, formatter: v => String(v).slice(2, 7).replace('-', '/'), hideOverlap: true }
  });
  const yAxis = (name, opt) => Object.assign({
    type: 'value', name, position: 'left',
    nameTextStyle: { ...text, fontSize: 10, color: '#a0a7b4' },
    splitLine: { lineStyle: { color: '#eef0f3' } }, axisLabel: text,
    scale: true, axisLine: { show: false }, axisTick: { show: false }
  }, opt || {});

  /* ============ 图 1：RR25 + 标的远期价（看背离） ============ */
  const rrChart = mk($('#chartRr'), {});
  function renderRr() {
    const u = getU(), i0 = i0Of();
    const ds = dates.slice(i0);
    const rr = series(u, 'near', 'rr25').slice(i0);
    const px = series(u, 'near', 'fwd').slice(i0);

    const all = clean(series(u, 'near', 'rr25'));
    const med = quantile(all, 0.5), lo = quantile(all, 0.1), hi = quantile(all, 0.9);
    const cur = lastVal(series(u, 'near', 'rr25'));

    rrChart.setOption({
      animation: false,
      grid: { left: 54, right: 62, top: 34, bottom: 42 },
      legend: {
        top: 0, left: 0, itemWidth: 12, itemHeight: 8, itemGap: 16, textStyle: text,
        data: ['近月 RR25', '标的远期价']
      },
      tooltip: {
        ...tipBase,
        formatter: p => {
          const k = dates.indexOf(p[0].axisValue);
          const r = rr[k - i0], f = px[k - i0];
          return `<div style="font-family:monospace;color:#b9bfd6;margin-bottom:5px">${p[0].axisValue}</div>`
            + tipRow('近月 RR25', r == null ? '—' : num(r, 2) + ' pp', r == null ? null : (r >= 0 ? '#ffb9c2' : '#8fe0c5'))
            + tipRow('标的远期价', f == null ? '—' : f.toFixed(4))
            + `<div style="margin-top:5px;color:#98a0b4;font-size:11px">中位 ${med == null ? '—' : num(med, 2)}pp · 10~90 分位 ${lo == null ? '—' : num(lo, 2) + '~' + num(hi, 2) + 'pp'}</div>`;
        }
      },
      xAxis: xAxis(ds),
      yAxis: [
        yAxis('RR25（pp）'),
        yAxis('标的（元）', {
          position: 'right', splitLine: { show: false },
          nameTextStyle: { ...text, fontSize: 10, color: GREY },
          axisLabel: { ...text, color: GREY, formatter: v => v.toFixed(2) }
        })
      ],
      dataZoom: zoom(),
      series: [
        {
          name: '近月 RR25', type: 'line', yAxisIndex: 0, data: rr, z: 5,
          symbol: 'none', lineStyle: { width: 2.1, color: BLUE },
          areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: 'rgba(0,0,102,.14)' }, { offset: 1, color: 'rgba(0,0,102,0)' }]) },
          markLine: med === null ? undefined : {
            silent: true, symbol: 'none', animation: false,
            label: { show: true, formatter: '中位 ' + med.toFixed(2), fontSize: 10, color: '#a0a7b4', position: 'insideStartTop' },
            lineStyle: { color: '#c9cee0', type: 'dashed', width: 1 },
            data: [{ yAxis: med }]
          },
          markArea: (lo === null || hi === null) ? undefined : {
            silent: true, itemStyle: { color: 'rgba(0,0,102,.045)' },
            label: { show: false }, data: [[{ yAxis: lo }, { yAxis: hi }]]
          }
        },
        {
          name: '标的远期价', type: 'line', yAxisIndex: 1, data: px, z: 3,
          symbol: 'none', smooth: true,
          lineStyle: { width: 1.3, color: GREY, type: 'dashed' },
          endLabel: {
            show: true, distance: 4, fontSize: 10, color: GREY, fontFamily: 'monospace',
            formatter: p => p.value == null ? '' : p.value.toFixed(2)
          }
        }
      ]
    }, true);

    const hint = $('#rrHint');
    if (hint) {
      const p = pctile(series(u, 'near', 'rr25'), cur);
      hint.innerHTML = cur === null ? '—'
        : `当前 <b>${num(cur, 2)}pp</b>　·　历史分位 <b>${p === null ? '—' : p + '%'}</b>　·　`
          + `中位 <b>${med === null ? '—' : num(med, 2)}</b>　·　10~90 分位 <b>${lo === null ? '—' : num(lo, 2)}~${num(hi, 2)}</b>`;
    }
  }

  /* ============ 图 2：ATM IV + 期限价差 ============ */
  const ivChart = mk($('#chartIv'), {});
  function renderIv() {
    const u = getU(), i0 = i0Of();
    const ds = dates.slice(i0);
    const nearAll = series(u, 'near', 'atm_iv');
    const farAll = series(u, 'far', 'atm_iv');
    const midAll = series(u, 'mid', 'atm_iv');
    const near = nearAll.slice(i0);
    // 期限价差：优先季月，季月缺失退回次月，保证序列连续
    const spread = nearAll.map((v, i) => {
      const o = (farAll[i] != null) ? farAll[i] : ((midAll[i] != null) ? midAll[i] : null);
      return (v == null || o == null) ? null : +(o - v).toFixed(2);
    }).slice(i0);

    ivChart.setOption({
      animation: false,
      grid: { left: 50, right: 56, top: 34, bottom: 42 },
      legend: {
        top: 0, left: 0, itemWidth: 12, itemHeight: 8, itemGap: 16, textStyle: text,
        data: ['近月 ATM IV', '远−近 价差']
      },
      tooltip: {
        ...tipBase,
        formatter: p => {
          const k = dates.indexOf(p[0].axisValue);
          return `<div style="font-family:monospace;color:#b9bfd6;margin-bottom:5px">${p[0].axisValue}</div>`
            + tipRow('近月 ATM IV', near[k - i0] == null ? '—' : near[k - i0].toFixed(2) + '%')
            + tipRow('远−近 价差', spread[k - i0] == null ? '—' : num(spread[k - i0], 2) + 'pp',
                spread[k - i0] == null ? null : (spread[k - i0] >= 0 ? '#ffb9c2' : '#8fe0c5'));
        }
      },
      xAxis: xAxis(ds),
      yAxis: [
        yAxis('IV（%）', { scale: false, min: v => Math.max(0, Math.floor(v.min - 2)) }),
        yAxis('价差（pp）', { position: 'right', splitLine: { show: false } })
      ],
      dataZoom: zoom(),
      series: [
        {
          name: '远−近 价差', type: 'bar', yAxisIndex: 1, data: spread, z: 2, barMaxWidth: 5,
          itemStyle: { color: p => (p.value == null ? 'transparent' : (p.value >= 0 ? 'rgba(199,0,11,.28)' : 'rgba(13,122,99,.28)')) }
        },
        {
          name: '近月 ATM IV', type: 'line', yAxisIndex: 0, data: near, z: 4,
          symbol: 'none', lineStyle: { width: 2.2, color: BLUE },
          areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: 'rgba(0,0,102,.16)' }, { offset: 1, color: 'rgba(0,0,102,0)' }]) },
          endLabel: {
            show: true, distance: 4, fontSize: 10, color: BLUE, fontFamily: 'monospace',
            formatter: p => p.value == null ? '' : p.value.toFixed(1) + '%'
          }
        }
      ]
    }, true);
  }

  /* ============ 图 3：RR25 期限结构（当日 vs 样本均值） ============ */
  const termChart = mk($('#chartTerm'), {});
  function renderTerm() {
    const u = getU();
    const keys = ['near', 'mid', 'far'];
    const cats = keys.map(k => BUCKET_NAME[k]);
    const days = keys.map(k => lastVal(series(u, k, 'days')));
    const now = keys.map(k => lastVal(series(u, k, 'rr25')));
    const avg = keys.map(k => {
      const a = clean(series(u, k, 'rr25'));
      return a.length ? +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(2) : null;
    });

    termChart.setOption({
      animation: false,
      grid: { left: 52, right: 20, top: 32, bottom: 36 },
      legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 8, itemGap: 16, textStyle: text,
        data: ['当日', '样本均值'] },
      tooltip: {
        ...tipBase, axisPointer: { type: 'shadow' },
        formatter: p => {
          const i = p[0].dataIndex;
          return `<div style="color:#b9bfd6;margin-bottom:5px">${cats[i]}${days[i] == null ? '' : ' · ' + days[i] + ' 天'}</div>`
            + tipRow('当日', now[i] == null ? '—' : num(now[i], 2) + ' pp', now[i] == null ? null : (now[i] >= 0 ? '#ffb9c2' : '#8fe0c5'))
            + tipRow('样本均值', avg[i] == null ? '—' : num(avg[i], 2) + ' pp');
        }
      },
      xAxis: {
        type: 'category', data: cats, axisTick: { show: false },
        axisLine: { lineStyle: { color: '#e2e4e9' } },
        axisLabel: { ...text, formatter: (v, i) => days[i] == null ? v : v + '\n' + days[i] + 'd' }
      },
      yAxis: yAxis('RR25（pp）'),
      series: [
        {
          name: '样本均值', type: 'bar', data: avg, barMaxWidth: 24, barGap: '-100%', z: 1,
          itemStyle: { color: 'rgba(105,112,127,.16)', borderRadius: [2, 2, 0, 0] }
        },
        {
          name: '当日', type: 'bar', data: now, barMaxWidth: 24, z: 3,
          itemStyle: {
            color: p => (p.value == null ? 'transparent' : (p.value >= 0 ? 'rgba(199,0,11,.72)' : 'rgba(13,122,99,.68)')),
            borderRadius: [2, 2, 0, 0]
          },
          label: {
            show: true, position: 'top', fontSize: 10, fontFamily: 'monospace',
            color: '#69707f', formatter: p => p.value == null ? '' : num(p.value, 2)
          }
        }
      ]
    }, true);
  }

  /* ============ 图 4：RR25 分布（让分位可视化） ============ */
  const histChart = mk($('#chartHist'), {});
  function renderHist() {
    const u = getU();
    const a = clean(series(u, 'near', 'rr25'));
    if (!a.length) return;
    const cur = lastVal(series(u, 'near', 'rr25'));
    const lo = Math.min(...a), hi = Math.max(...a);
    const nb = 18;
    const step = (hi - lo) / nb || 1;
    const bins = new Array(nb).fill(0);
    a.forEach(v => { bins[Math.min(nb - 1, Math.floor((v - lo) / step))]++; });
    const centers = bins.map((_, i) => +(lo + step * (i + 0.5)).toFixed(2));
    const curBin = cur == null ? -1 : Math.min(nb - 1, Math.floor((cur - lo) / step));

    histChart.setOption({
      animation: false,
      grid: { left: 44, right: 18, top: 20, bottom: 30 },
      tooltip: {
        ...tipBase, axisPointer: { type: 'shadow' },
        formatter: p => {
          const i = p[0].dataIndex;
          const from = (lo + step * i).toFixed(2), to = (lo + step * (i + 1)).toFixed(2);
          return `<div style="color:#b9bfd6;margin-bottom:4px">${from} ~ ${to} pp</div>`
            + `<b style="font-family:monospace">${bins[i]} 天</b>`
            + ` <span style="color:#98a0b4">(${(bins[i] / a.length * 100).toFixed(0)}%)</span>`;
        }
      },
      xAxis: {
        type: 'category', data: centers.map(String), axisTick: { show: false },
        axisLine: { lineStyle: { color: '#e2e4e9' } },
        axisLabel: { ...text, fontSize: 10, interval: 2 }
      },
      yAxis: {
        type: 'value', name: '天数', nameTextStyle: { ...text, fontSize: 10, color: '#a0a7b4' },
        splitLine: { lineStyle: { color: '#eef0f3' } }, axisLabel: { ...text, fontSize: 10 },
        axisLine: { show: false }, axisTick: { show: false }
      },
      series: [{
        name: '天数', type: 'bar',
        data: bins.map((v, i) => ({
          value: v,
          itemStyle: {
            color: i === curBin ? '#c7000b' : 'rgba(0,0,102,.28)',
            borderRadius: [1, 1, 0, 0]
          }
        })),
        barMaxWidth: 18,
        markLine: {
          silent: true, symbol: 'none',
          label: { show: true, fontSize: 10, color: '#c7000b', formatter: '当前' },
          lineStyle: { color: '#c7000b', width: 1.4 },
          data: curBin < 0 ? [] : [{ xAxis: curBin }]
        }
      }]
    }, true);
  }

  /* ---------------- 明细表 ---------------- */
  (function renderTable() {
    const tb = $('#optTable tbody');
    if (!tb) return;
    const rows = [];
    under.forEach(u => ['near', 'mid', 'far'].forEach(b => {
      const v = {
        code: u.code, name: u.name, bucket: b,
        days: lastVal(series(u, b, 'days')),
        iv: lastVal(series(u, b, 'atm_iv')),
        rr: lastVal(series(u, b, 'rr25')),
        rr10: lastVal(series(u, b, 'rr10')),
        rr40: lastVal(series(u, b, 'rr40')),
        n: lastVal(series(u, b, 'n')),
        w: lastVal(series(u, b, 'width')),
        mfis: lastVal(series(u, b, 'mfis')),
        mfik: lastVal(series(u, b, 'mfik')),
        rix: lastVal(series(u, b, 'rix')),
      };
      if (v.rr !== null || v.iv !== null) rows.push(v);
    }));
    tb.innerHTML = rows.map(r => `<tr>
      <td><span class="code">${r.code}</span> <span class="etf-name">${r.name}</span></td>
      <td>${BUCKET_NAME[r.bucket]}</td>
      <td class="num">${r.days == null ? '—' : r.days + ' d'}</td>
      <td class="num">${r.iv == null ? '—' : r.iv.toFixed(2) + '%'}</td>
      <td class="num ${cls(r.rr)}">${num(r.rr, 2)}</td>
      <td class="num ${cls(r.rr10)}">${num(r.rr10, 2)}</td>
      <td class="num ${cls(r.rr40)}">${num(r.rr40, 2)}</td>
      <td class="num">${r.n == null ? '—' : r.n}</td>
      <td class="num">${r.w == null ? '—' : r.w.toFixed(2)}</td>
      <td class="num ${cls(r.mfis)}">${num(r.mfis, 2)}</td>
      <td class="num">${num(r.mfik, 2, false)}</td>
      <td class="num">${r.rix == null ? '—' : r.rix.toFixed(4)}</td>
    </tr>`).join('');
  })();

  /* ---------------- 交互 ---------------- */
  function renderAll() { renderRr(); renderIv(); renderTerm(); renderHist(); }

  $$('#optUnderSeg button').forEach(b => b.addEventListener('click', () => {
    $$('#optUnderSeg button').forEach(x => x.classList.remove('on'));
    b.classList.add('on'); state.u = b.dataset.u; renderAll();
  }));
  $$('#optRangeSeg button').forEach(b => b.addEventListener('click', () => {
    $$('#optRangeSeg button').forEach(x => x.classList.remove('on'));
    b.classList.add('on'); state.range = b.dataset.r; renderAll();
  }));

  renderAll();
})();
