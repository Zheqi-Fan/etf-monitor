/* ETF 资金流监测 · 盘中实时面板
 *
 * 数据源：腾讯行情 qt.gtimg.cn（实测 Access-Control-Allow-Origin: *，响应 GBK）
 *   一次请求拿全 10 只核心 ETF + 沪深300，约 7 KB
 *   字段：[1]名称 [2]代码 [3]现价 [4]昨收 [31]涨跌额 [32]涨跌幅
 *         [37]成交额(万元) [78]IOPV(实时估算净值) [81]昨日净值
 *
 * 重要边界：ETF 份额只有每日盘后的申赎清单才有，**没有任何实时源**。
 * 所以这里能实时的是「价格 / IOPV / 溢价 / 成交额」，不含份额与净申购。
 */
(function () {
  const D = window.DASHBOARD_DATA;
  const panel = document.getElementById('rtPanel');
  if (!panel || !D || !D.etfs) return;

  const $ = (s, el = document) => el.querySelector(s);
  const CORE = D.etfs.filter(e => e.tier === 1);
  if (!CORE.length) return;

  const API = 'https://qt.gtimg.cn/q=';
  const IDX = 'sh000300';
  const TICK_MS = 60000;
  const W_MA20 = (function () {
    // 核心池 20 日平均单日 ETF 成交额（亿元），作为盘中进度基准
    const arr = (D.total.etf_turnover || []).filter(v => v != null).slice(-20);
    return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
  })();

  const RED = '#c7000b', GREEN = '#0d7a63', BLUE = '#000066';
  const chartText = { color: '#69707f', fontSize: 11, fontFamily: '-apple-system,PingFang SC,sans-serif' };

  /* ---------------- 交易时段（北京时间） ---------------- */
  function nowBJ() {
    // 用 UTC 偏移直接构造，避免依赖访客本地时区
    const t = new Date();
    return new Date(t.getTime() + (t.getTimezoneOffset() + 480) * 60000);
  }
  function sessionState() {
    const d = nowBJ();
    const wd = d.getDay();
    const hm = d.getHours() * 100 + d.getMinutes();
    if (wd === 0 || wd === 6) return 'closed';
    if (hm >= 915 && hm < 930) return 'pre';
    if ((hm >= 930 && hm <= 1130) || (hm >= 1300 && hm <= 1500)) return 'open';
    if (hm > 1130 && hm < 1300) return 'break';
    if (hm > 1500 && hm < 1510) return 'closing';
    return 'closed';
  }
  const SESSION_TXT = { open: '交易中', pre: '集合竞价', break: '午间休市', closing: '已收盘', closed: '非交易时段' };

  /* ---------------- 取数 ---------------- */
  function listUrl() {
    const q = CORE.map(e => (e.ex === 'SH' ? 'sh' : 'sz') + e.code);
    return API + q.concat([IDX]).join(',');
  }

  async function fetchQuotes() {
    const res = await fetch(listUrl(), { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const buf = await res.arrayBuffer();
    // 腾讯这个接口是 GBK，中文名称必须按 GBK 解
    const text = new TextDecoder('gbk').decode(buf);
    const out = {};
    const re = /v_(\w+)="([^"]*)"/g;
    let m;
    while ((m = re.exec(text))) out[m[1]] = m[2].split('~');
    return out;
  }

  const num = v => {
    const f = parseFloat(v);
    return Number.isFinite(f) ? f : null;
  };

  /* ---------------- 状态 ---------------- */
  const hist = [];            // 会话内累积的加权溢价 { t, v }
  let last = null;

  function render(quotes) {
    const stamp = (quotes[IDX] && quotes[IDX][30]) || '';
    const day = stamp.slice(0, 8);
    const hhmm = stamp.slice(8, 12);
    const today = (() => {
      const d = nowBJ();
      return String(d.getFullYear()) + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
    })();
    const tradeDay = day && day === today;

    const rows = [];
    let wSum = 0, pSum = 0, amtSum = 0;
    for (const e of CORE) {
      const f = quotes[(e.ex === 'SH' ? 'sh' : 'sz') + e.code];
      if (!f || f.length < 82) continue;
      const price = num(f[3]);
      const iopv = num(f[78]);
      const nav = num(f[81]);
      const amt = num(f[37]);          // 万元
      const prem = (price && iopv) ? (price / iopv - 1) * 10000 : null;
      const w = e.aum_last || 0;
      if (prem != null && w > 0) { pSum += prem * w; wSum += w; }
      if (amt != null) amtSum += amt / 1e4;   // 万元 → 亿元
      rows.push({ code: e.code, name: e.name, price: price, chg: num(f[32]),
                  iopv: iopv, nav: nav, prem: prem, amt: amt == null ? null : amt / 1e4 });
    }
    if (!rows.length) return;

    const wPrem = wSum > 0 ? pSum / wSum : null;
    const idx = quotes[IDX] || [];

    /* --- 徽章与时间 --- */
    const st = sessionState();
    const badge = $('#rtBadge');
    const live = st === 'open' || st === 'pre' || st === 'closing';
    badge.textContent = tradeDay ? SESSION_TXT[st] : '休市 · 显示最近一个交易日';
    badge.className = 'rt-badge' + (live && tradeDay ? ' on' : '');
    $('#rtTime').textContent = tradeDay
      ? `${hhmm.slice(0, 2)}:${hhmm.slice(2)} 更新 · 每 60 秒`
      : (stamp ? `最后数据 ${stamp.slice(4, 6)}-${stamp.slice(6, 8)} ${hhmm.slice(0, 2)}:${hhmm.slice(2)}` : '—');

    /* --- 顶部条 --- */
    const idxChg = num(idx[32]);
    const sg = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2);
    const cls = v => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
    $('#rtStrip').innerHTML = [
      { k: '沪深300', v: num(idx[3]) == null ? '—' : num(idx[3]).toFixed(2),
        sub: idxChg == null ? '' : sg(idxChg) + '%', c: idxChg > 0 ? RED : GREEN },
      { k: '核心池加权实时溢价', v: wPrem == null ? '—' : (wPrem > 0 ? '+' : '') + wPrem.toFixed(0) + ' bp',
        sub: '按昨日规模加权', c: wPrem > 0 ? RED : GREEN },
      { k: '核心池 ETF 成交额', v: amtSum.toFixed(0) + ' 亿',
        // 盘中是部分时段，不能直接跟"全天均值"算百分比（成交额是 U 型分布）
        sub: (W_MA20 ? `20日均单日 ${W_MA20.toFixed(0)} 亿 · 截至 ${hhmm.slice(0, 2)}:${hhmm.slice(2)}` : '—'),
        c: BLUE },
      { k: '实时溢价为正的只数', v: rows.filter(r => r.prem > 0).length + ' / ' + rows.length,
        sub: '越高说明买盘越集中', c: GOLD_OF(rows) }
    ].map(x => `
      <div class="rt-cell">
        <label>${x.k}</label>
        <div class="v" style="color:${x.c}">${x.v}</div>
        <div class="sub">${x.sub}</div>
      </div>`).join('');

    /* --- 明细表 --- */
    const tb = $('#rtTable tbody');
    if (tb) {
      tb.innerHTML = rows.map(r => `<tr>
        <td class="mono">${r.code}</td>
        <td>${r.name}</td>
        <td class="num">${r.price == null ? '—' : r.price.toFixed(3)}</td>
        <td class="num ${cls(r.chg)}">${r.chg == null ? '—' : sg(r.chg) + '%'}</td>
        <td class="num">${r.iopv == null ? '—' : r.iopv.toFixed(4)}</td>
        <td class="num ${cls(r.prem)}">${r.prem == null ? '—' : (r.prem > 0 ? '+' : '') + r.prem.toFixed(0)}</td>
        <td class="num">${r.amt == null ? '—' : r.amt.toFixed(1)}</td>
      </tr>`).join('');
    }

    /* --- 溢价曲线（会话累积） --- */
    if (wPrem != null && tradeDay) {
      const t = hhmm.slice(0, 2) + ':' + hhmm.slice(2);
      if (!hist.length || hist[hist.length - 1].t !== t) hist.push({ t: t, v: +wPrem.toFixed(1) });
      if (hist.length > 400) hist.shift();
    }
    drawPremium();

    last = { wPrem: wPrem, rows: rows, day: day, hhmm: hhmm };
  }

  function GOLD_OF(rows) {
    const n = rows.filter(r => r.prem > 0).length;
    return n >= rows.length * 0.7 ? RED : (n <= rows.length * 0.3 ? GREEN : '#a8890a');
  }

  /* ---------------- 溢价曲线 ---------------- */
  let rtChart = null;
  function drawPremium() {
    const el = $('#chartRtPremium');
    if (!el || !window.Plotly) return;
    if (hist.length < 2) {
      if (!rtChart) el.innerHTML = '<p style="padding:28px 8px;color:#878e9d;font-size:12px">'
        + '溢价曲线从本页打开后开始累积（每 60 秒一个点），再等一会儿就有点了。</p>';
      return;
    }
    if (!rtChart) { el.innerHTML = ''; rtChart = el; }
    const xs = hist.map(h => h.t), ys = hist.map(h => h.v);
    const absMax = Math.max(10, ...ys.map(Math.abs));
    Plotly.react(el, [{
      x: xs, y: ys, type: 'scatter', mode: 'lines', name: '加权溢价',
      line: { color: BLUE, width: 1.8 },
      fill: 'tozeroy', fillcolor: 'rgba(0,0,102,.10)',
      hovertemplate: '%{y:+.0f} bp<extra></extra>'
    }], {
      margin: { l: 52, r: 14, t: 12, b: 30 },
      paper_bgcolor: '#fff', plot_bgcolor: '#fff',
      font: { family: '-apple-system,PingFang SC,sans-serif', size: 11, color: '#69707f' },
      showlegend: false,
      hovermode: 'x unified',
      hoverlabel: { bgcolor: 'rgba(0,0,45,.95)', bordercolor: 'rgba(0,0,45,.95)',
        font: { color: '#e9ecf5', size: 11, family: 'monospace' } },
      xaxis: { type: 'category', showgrid: false, tickfont: { size: 10 }, nticks: 6 },
      yaxis: { range: [-absMax, absMax], gridcolor: '#eef0f3', zeroline: true,
        zerolinecolor: '#d7dae3', ticksuffix: ' bp', tickfont: { size: 10 }, nticks: 5 }
    }, { responsive: true, displayModeBar: false, displaylogo: false });
  }

  /* ---------------- 循环 ---------------- */
  let timer = null, busy = false;
  async function tick() {
    if (busy || document.hidden) return;
    busy = true;
    try {
      render(await fetchQuotes());
      panel.hidden = false;
    } catch (err) {
      const badge = $('#rtBadge');
      if (badge) {
        badge.textContent = '实时数据不可用';
        badge.className = 'rt-badge off';
        badge.title = String(err && err.message || err);
      }
      if (!last) panel.hidden = false;
    } finally {
      busy = false;
    }
  }

  // 收盘 / 周末不轮询，只取一次把最近一个交易日的数据显示出来
  panel.hidden = false;
  tick();
  const st = sessionState();
  if (st === 'open' || st === 'pre' || st === 'break' || st === 'closing') {
    if (typeof setInterval === 'function') timer = setInterval(tick, TICK_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  }
  window.addEventListener('beforeunload', () => { if (timer) clearInterval(timer); });
})();
