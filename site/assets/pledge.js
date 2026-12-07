/* 全市场股权质押 · 由 fetch_pledge.py 生成的 pledge_data.js 驱动 */
(function () {
  const D = window.PLEDGE_DATA;
  const el = document.getElementById('chartPledge');
  if (!el || !D || !D.dates || !D.dates.length) return;

  const BLUE = '#000066', GOLD = '#a8890a';
  const text = { color: '#69707f', fontSize: 11, fontFamily: '-apple-system,PingFang SC,sans-serif' };
  const num = (v, d, sign) => {
    if (v === null || v === undefined) return '—';
    const s = Math.abs(v).toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
    return (sign ? (v > 0 ? '+' : v < 0 ? '−' : '') : (v < 0 ? '−' : '')) + s;
  };

  const dates = D.dates, shares = D.shares || [], mv = D.mv || [], ratio = D.ratio || [];
  const M = D.meta || {};
  const set = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
  set('plAsOf', M.asof || '—');
  set('plRange', dates[0].slice(0, 7) + ' – ' + dates[dates.length - 1].slice(0, 7));

  // 峰值标记：质押市值最高那个月
  let pk = 0;
  for (let i = 1; i < mv.length; i++) if (mv[i] > mv[pk]) pk = i;
  set('plPeak', `峰值 ${dates[pk].slice(0, 7)} · ${num(mv[pk], 0, false)} 亿`);
  // 说明文字里的数字也从数据取，免得手写的峰值/现值过几个月就对不上
  let rp = 0;
  for (let i = 1; i < ratio.length; i++) if ((ratio[i] || 0) > (ratio[rp] || 0)) rp = i;
  set('plPkMv', num(mv[pk] / 1e4, 2, false) + ' 万亿');
  set('plPkRatio', (ratio[rp] == null ? '—' : ratio[rp].toFixed(1) + '%'));
  set('plNowRatio', (ratio[ratio.length - 1] == null ? '—' : ratio[ratio.length - 1].toFixed(2) + '%'));
  set('plNowMv', num(mv[mv.length - 1] / 1e4, 2, false) + ' 万亿');

  const c = echarts.init(el, null, { renderer: 'canvas' });

  c.setOption({
    animation: false,
    grid: { left: 62, right: 62, top: 34, bottom: 40 },
    legend: {
      top: 0, left: 0, itemWidth: 12, itemHeight: 8, itemGap: 18, textStyle: text,
      data: ['质押市值（亿元）', '质押股数（亿股）']
    },
    tooltip: {
      trigger: 'axis',
      backgroundColor: 'rgba(0,0,45,.95)', borderWidth: 0, padding: [10, 14],
      textStyle: { color: '#e9ecf5', fontSize: 12 },
      formatter: p => {
        const i = dates.indexOf(p[0].axisValue);
        const row = (n, v, c2) => `<div style="display:flex;justify-content:space-between;gap:26px;line-height:1.9">`
          + `<span style="color:#b9bfd6">${n}</span>`
          + `<b style="font-family:monospace;color:${c2}">${v}</b></div>`;
        return `<div style="font-family:monospace;color:#b9bfd6;margin-bottom:5px">${p[0].axisValue}</div>`
          + row('质押市值', num(mv[i], 0, false) + ' 亿元', '#dfe3ee')
          + row('质押股数', num(shares[i], 1, false) + ' 亿股', '#dfe3ee')
          + row('质押占总股本', (ratio[i] == null ? '—' : ratio[i].toFixed(2) + '%'), GOLD)
          + `<div style="margin-top:5px;color:#98a0b4;font-size:11px">`
          + `${(D.n_priced || [])[i] || '—'} / ${(D.n_stock || [])[i] || '—'} 只计入市值</div>`;
      }
    },
    xAxis: {
      type: 'category', data: dates, boundaryGap: false,
      axisLine: { lineStyle: { color: '#e2e4e9' } }, axisTick: { show: false },
      axisLabel: { ...text, formatter: v => v.slice(2, 7).replace('-', '/'), hideOverlap: true }
    },
    yAxis: [
      {
        type: 'value', name: '质押市值（亿元）', nameLocation: 'end', nameGap: 10,
        nameTextStyle: { ...text, fontSize: 10, color: BLUE, align: 'left' },
        splitLine: { lineStyle: { color: '#eef0f3' } }, axisLabel: text,
        axisLine: { show: false }, axisTick: { show: false }
      },
      {
        type: 'value', name: '质押股数（亿股）', nameLocation: 'end', nameGap: 10,
        position: 'right', splitLine: { show: false },
        nameTextStyle: { ...text, fontSize: 10, color: GOLD, align: 'right' },
        axisLabel: { ...text, color: GOLD },
        axisLine: { show: false }, axisTick: { show: false }
      }
    ],
    series: [
      {
        name: '质押市值（亿元）', type: 'line', yAxisIndex: 0, data: mv,
        symbol: 'circle', symbolSize: 5, showSymbol: false, smooth: false, z: 4,
        lineStyle: { width: 2.0, color: BLUE }, itemStyle: { color: BLUE },
        areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
          { offset: 0, color: 'rgba(0,0,102,.16)' }, { offset: 1, color: 'rgba(0,0,102,0)' }]) },
        markPoint: {
          symbol: 'pin', symbolSize: 34, silent: true,
          itemStyle: { color: 'rgba(0,0,102,.75)' },
          label: { fontSize: 10, color: '#fff', formatter: () => '峰值' },
          data: [{ coord: [dates[pk], mv[pk]], value: mv[pk] }]
        },
        endLabel: {
          show: true, distance: 6, fontSize: 11, fontWeight: 600, color: BLUE,
          fontFamily: 'monospace', formatter: p2 => num(p2.value, 0, false)
        }
      },
      {
        name: '质押股数（亿股）', type: 'line', yAxisIndex: 1, data: shares,
        symbol: 'none', z: 3,
        lineStyle: { width: 1.7, color: GOLD, type: 'dashed' },
        endLabel: {
          show: true, distance: 6, fontSize: 11, fontWeight: 600, color: GOLD,
          fontFamily: 'monospace', formatter: p2 => num(p2.value, 0, false)
        }
      }
    ]
  }, true);

  window.addEventListener('resize', () => c.resize());
})();
