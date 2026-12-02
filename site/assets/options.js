/* 期权隐含矩页 · 由 fetch_options.py 生成的 options_data.js 驱动 */
(function () {
  const D = window.OPTIONS_DATA;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));

  const RED = '#c7000b', GREEN = '#0d7a63', BLUE = '#000066', GOLD = '#a8890a';
  const BUCKET_NAME = { near: '近月', mid: '次月', far: '季月' };
  const BUCKET_COLOR = { near: BLUE, mid: '#5b7cc4', far: '#a8b0c8' };
  const text = { color: '#69707f', fontSize: 11, fontFamily: '-apple-system,PingFang SC,sans-serif' };
  const tipBase = {
    trigger: 'axis', backgroundColor: 'rgba(0,0,45,.95)', borderWidth: 0,
    textStyle: { color: '#e9ecf5', fontSize: 12 }
  };

  function num(v, d = 2, sign = true) {
    if (v === null || v === undefined || Number.isNaN(v)) return '—';
    const s = Math.abs(v).toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
    return (sign ? (v > 0 ? '+' : v < 0 ? '−' : '') : (v < 0 ? '−' : '')) + s;
  }
  const cls = v => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
  const pctile = (arr, v) => {
    const a = arr.filter(x => x !== null && x !== undefined);
    if (!a.length || v === null || v === undefined) return null;
    return Math.round(a.filter(x => x < v).length / a.length * 100);
  };

  if (!D) {
    $$('.opt-empty').forEach(e => { e.hidden = false; });
    return;
  }

  const dates = D.dates || [];
  const N = dates.length;
  const IDX = N - 1;
  const under = D.underlyings || [];
  const current = under.find(u => u.primary) || under[0];

  /* ---------------- 头部 ---------------- */
  $('#optFrom').textContent = (D.meta && D.meta.from) || '—';
  $('#optDays').textContent = N;
  $('#optAsOf').textContent = (D.meta && D.meta.asof) || '—';
  $('#optTblDate').textContent = (D.meta && D.meta.asof) || '—';

  const series = (u, bucket, col) => (u[bucket] && u[bucket][col]) || [];
  const lastVal = arr => { for (let i = arr.length - 1; i >= 0; i--) if (arr[i] !== null && arr[i] !== undefined) return arr[i]; return null; };
  const prevVal = (arr, back) => {
    let seen = 0;
    for (let i = arr.length - 1; i >= 0; i--) {
      if (arr[i] === null || arr[i] === undefined) continue;
      if (seen === back) return arr[i];
      seen++;
    }
    return null;
  };

  /* ---------------- KPI ---------------- */
  (function renderKpis() {
    const kp = $('#optKpis');
    if (!kp) return;
    const rrNear = series(current, 'near', 'rr25');
    const ivNear = series(current, 'near', 'atm_iv');
    const rr20ago = prevVal(rrNear, 20);
    const cur = lastVal(rrNear);
    const chg20 = (cur !== null && rr20ago !== null) ? cur - rr20ago : null;
    const pct = pctile(rrNear, cur);

    const k2 = under.find(u => !u.primary);
    const k2rr = k2 ? lastVal(series(k2, 'near', 'rr25')) : null;
    const k2n = k2 ? lastVal(series(k2, 'near', 'atm_iv')) : null;

    const items = [
      {
        label: '25Δ 风险逆转（近月）', v: cur, unit: 'pp', sub: '正值＝左尾更贵',
        color: cur === null ? BLUE : (cur >= 0 ? RED : GREEN)
      },
      { label: 'ATM 隐含波动率', v: lastVal(ivNear), unit: '%', sub: '年化，近月', color: BLUE, noSign: true },
      {
        label: 'RR25 · 近 20 日变化', v: chg20, unit: 'pp',
        sub: cur !== null && rr20ago !== null ? `20 日前 ${num(rr20ago, 2)} → ${num(cur, 2)}` : '数据不足',
        color: chg20 === null ? BLUE : (chg20 >= 0 ? RED : GREEN)
      },
      { label: 'RR25 历史分位', v: pct, unit: '%', sub: `样本 ${rrNear.filter(x => x !== null).length} 天`, color: GOLD, noSign: true },
    ];
    if (k2) {
      items.push({
        label: k2.name + ' RR25', v: k2rr, unit: 'pp', sub: '同档 ATM ' + (k2n === null ? '—' : k2n + '%'),
        color: k2rr === null ? BLUE : (k2rr >= 0 ? RED : GREEN)
      });
    }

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
    const el = $('#optSummary');
    const note = $('#optSummaryNote');
    if (!el) return;
    const rr = series(current, 'near', 'rr25');
    const cur = lastVal(rr);
    const p = pctile(rr, cur);
    const ago20 = prevVal(rr, 20);
    const chg = (cur !== null && ago20 !== null) ? cur - ago20 : null;
    const iv = lastVal(series(current, 'near', 'atm_iv'));

    if (cur === null) { el.textContent = '期权读数不足'; return; }
    let txt = `${current.name} 近月 <b>RR25 ${num(cur, 2)}pp</b>`;
    txt += p === null ? '' : `，位于样本 <b>${p}% 分位</b>`;
    txt += chg === null ? '' : `，近 20 日${chg >= 0 ? '走阔' : '压缩'} <b>${Math.abs(chg).toFixed(2)}pp</b>`;
    txt += `；ATM 波动率 <b>${iv === null ? '—' : iv + '%'}</b>。`;

    if (p !== null && p <= 25) txt += ' <b>下行保护相对便宜</b>，是买保护的窗口。';
    else if (p !== null && p >= 75) txt += ' <b>保护已被定价得很贵</b>，卖保护的赔率更高但风险大。';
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
  const i0Of = () => {
    const n = RANGE[state.range];
    return n ? Math.max(0, N - n) : 0;
  };
  const getU = () => under.find(u => u.code === state.u) || current;

  const xAxis = ds => ({
    type: 'category', data: ds, boundaryGap: false, axisTick: { show: false },
    axisLine: { lineStyle: { color: '#e2e4e9' } },
    axisLabel: { ...text, formatter: v => String(v).slice(2, 7).replace('-', '/'), hideOverlap: true }
  });
  const yAxis = (name, pos) => ({
    type: 'value', name, position: pos || 'left',
    nameTextStyle: { ...text, fontSize: 10, color: '#a0a7b4' },
    splitLine: { lineStyle: { color: '#eef0f3' } }, axisLabel: text,
    scale: true, axisLine: { show: false }, axisTick: { show: false }
  });

  /* ---------------- RR25 时序 ---------------- */
  const rrChart = mk($('#chartRr'), {});
  function renderRr() {
    const u = getU();
    const i0 = i0Of();
    const ds = dates.slice(i0);
    const near = series(u, 'near', 'rr25').slice(i0);
    const mid = series(u, 'mid', 'rr25').slice(i0);
    const far = series(u, 'far', 'rr25').slice(i0);

    // 分位带在整条样本上算，不随可视区间变化
    const all = series(u, 'near', 'rr25').filter(v => v !== null);
    const q = p => all.length ? +quantile(all, p).toFixed(2) : null;
    const med = q(0.5), lo = q(0.1), hi = q(0.9);

    rrChart.setOption({
      animation: false,
      grid: { left: 54, right: 58, top: 30, bottom: 28 },
      legend: {
        top: 0, left: 0, itemWidth: 12, itemHeight: 8, itemGap: 14, textStyle: text,
        data: ['近月 RR25', '次月 RR25', '季月 RR25']
      },
      tooltip: {
        ...tipBase,
        formatter: p => {
          const d = p[0].axisValue;
          const k = dates.indexOf(d);
          const row = (n, v) => `<div style="display:flex;justify-content:space-between;gap:22px"><span>${n}</span>`
            + `<b style="font-family:monospace;color:${v == null ? '#b9bfd6' : v >= 0 ? '#ffb9c2' : '#8fe0c5'}">`
            + `${v == null ? '—' : num(v, 2) + ' pp'}</b></div>`;
          return `<div style="font-family:monospace;color:#b9bfd6;margin-bottom:5px">${d}</div>`
            + row('近月 RR25', near[k - i0])
            + row('次月 RR25', mid[k - i0])
            + row('季月 RR25', far[k - i0])
            + `<div style="margin-top:5px;color:#98a0b4;font-size:11px">历史中位 ${med == null ? '—' : med + 'pp'} · 10~90 分位 ${lo == null ? '—' : lo + '~' + hi + 'pp'}</div>`;
        }
      },
      xAxis: xAxis(ds),
      yAxis: yAxis('pp'),
      series: [
        { name: '近月 RR25', type: 'line', data: near, symbol: 'none',
          lineStyle: { width: 2.0, color: BUCKET_COLOR.near }, z: 4,
          markLine: med === null ? undefined : {
            silent: true, symbol: 'none', animation: false,
            label: { show: true, formatter: '中位 ' + med, fontSize: 10, color: '#a0a7b4', position: 'insideEndTop' },
            lineStyle: { color: '#c9cee0', type: 'dashed', width: 1 },
            data: [{ yAxis: med }]
          },
          markArea: (lo === null || hi === null) ? undefined : {
            silent: true, itemStyle: { color: 'rgba(0,0,102,.045)' },
            label: { show: false }, data: [[{ yAxis: lo }, { yAxis: hi }]]
          } },
        { name: '次月 RR25', type: 'line', data: mid, symbol: 'none', z: 3,
          lineStyle: { width: 1.4, color: BUCKET_COLOR.mid } },
        { name: '季月 RR25', type: 'line', data: far, symbol: 'none', z: 2,
          lineStyle: { width: 1.2, color: BUCKET_COLOR.far, type: 'dashed' } }
      ]
    }, true);
  }

  function quantile(arr, p) {
    const a = arr.slice().sort((x, y) => x - y);
    if (!a.length) return NaN;
    const i = (a.length - 1) * p;
    const lo = Math.floor(i), hi = Math.ceil(i);
    return lo === hi ? a[lo] : a[lo] + (a[hi] - a[lo]) * (i - lo);
  }

  /* ---------------- ATM IV 时序 ---------------- */
  const ivChart = mk($('#chartIv'), {});
  function renderIv() {
    const u = getU();
    const i0 = i0Of();
    const ds = dates.slice(i0);
    ivChart.setOption({
      animation: false,
      grid: { left: 52, right: 54, top: 30, bottom: 28 },
      legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 8, itemGap: 14, textStyle: text,
        data: ['近月', '次月', '季月'] },
      tooltip: {
        ...tipBase,
        formatter: p => `<div style="font-family:monospace;color:#b9bfd6;margin-bottom:5px">${p[0].axisValue}</div>`
          + p.map(x => `<div style="display:flex;justify-content:space-between;gap:22px"><span>${x.seriesName}</span>`
            + `<b style="font-family:monospace">${x.value == null ? '—' : x.value.toFixed(2) + '%'}</b></div>`).join('')
      },
      xAxis: xAxis(ds),
      yAxis: yAxis('%'),
      series: ['near', 'mid', 'far'].map((b, i) => ({
        name: BUCKET_NAME[b], type: 'line', data: series(u, b, 'atm_iv').slice(i0),
        symbol: 'none', z: 4 - i,
        lineStyle: { width: i === 0 ? 2.0 : 1.3, color: BUCKET_COLOR[b], type: i === 2 ? 'dashed' : 'solid' },
        endLabel: { show: true, distance: 4, fontSize: 10, color: BUCKET_COLOR[b], fontFamily: 'monospace',
          formatter: p => p.value == null ? '' : p.value.toFixed(1) }
      }))
    }, true);
  }

  /* ---------------- 期限结构（当日） ---------------- */
  const termChart = mk($('#chartTerm'), {});
  function renderTerm() {
    const cats = ['近月', '次月', '季月'];
    const keys = ['near', 'mid', 'far'];
    const vals = keys.map(b => lastVal(series(getU(), b, 'rr25')));
    const days = keys.map(b => lastVal(series(getU(), b, 'days')));
    termChart.setOption({
      animation: false,
      grid: { left: 54, right: 30, top: 26, bottom: 26 },
      tooltip: {
        ...tipBase,
        formatter: p => {
          const i = p[0].dataIndex;
          return `<div style="color:#b9bfd6;margin-bottom:5px">${cats[i]} · ${days[i] == null ? '—' : days[i] + ' 天'}</div>`
            + `<b style="font-family:monospace;color:${vals[i] >= 0 ? '#ffb9c2' : '#8fe0c5'}">RR25 ${num(vals[i], 2)} pp</b>`;
        }
      },
      xAxis: { type: 'category', data: cats, axisTick: { show: false },
        axisLine: { lineStyle: { color: '#e2e4e9' } },
        axisLabel: { ...text, formatter: (v, i) => days[i] == null ? v : v + '\n' + days[i] + 'd' } },
      yAxis: yAxis('pp'),
      series: [{
        type: 'line', data: vals, symbol: 'circle', symbolSize: 7,
        lineStyle: { width: 2, color: BLUE },
        itemStyle: { color: p => (p.value >= 0 ? RED : GREEN) },
        markLine: { silent: true, symbol: 'none', label: { show: false },
          lineStyle: { color: '#b9bfd6', type: 'dashed', width: 1 }, data: [{ yAxis: 0 }] }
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
  function renderAll() { renderRr(); renderIv(); renderTerm(); }

  $$('#optUnderSeg button').forEach(b => b.addEventListener('click', () => {
    $$('#optUnderSeg button').forEach(x => x.classList.remove('on'));
    b.classList.add('on');
    state.u = b.dataset.u;
    renderAll();
  }));
  $$('#optRangeSeg button').forEach(b => b.addEventListener('click', () => {
    $$('#optRangeSeg button').forEach(x => x.classList.remove('on'));
    b.classList.add('on');
    state.range = b.dataset.r;
    renderAll();
  }));

  renderAll();
})();
