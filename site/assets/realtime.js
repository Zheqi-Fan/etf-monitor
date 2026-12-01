/* ETF 资金流监测 · 盘中「申购压力」面板
 *
 * 先说边界：ETF 份额只有每日盘后的申赎清单才有，**没有任何实时源**。
 * 所以「实时国家队净申购」这种东西不存在，任何号称实时的都是估算。
 *
 * 这里做的是能在盘中估的代理 —— 核心池 ETF 相对沪深300 的「超额放量」：
 *   放量倍数 = 今日某时刻累计成交额 / 过去 20 日同一时刻的累计成交额均值
 *   超额放量 = 核心池放量倍数 − 沪深300 放量倍数
 * 用「同一时刻」而不是「全日均值」，是因为成交额是 U 型分布，直接除全日均值
 * 会永远得到「缩量」。基准由 fetch_intraday.py 每日写入 data/intraday_data.js。
 *
 * 校准（16 只监控池，2026-11-04 ~ 11-30 的 19 个可比样本，14:30 时点，10 日基准）：
 *   超额放量 < 0   → 当日净申购均值  +57 亿（n=11）
 *   0.0 ~ 0.3     →              +170 亿（n=6）
 *   >= 0.3        →              +647 亿（n=2，最粗的一档）
 *   相关系数 r = +0.64；只放量看大盘 r 仅 +0.09，所以扣大盘是必要的降噪。
 * 14:00 前信号尚未形成（11:30 时 r 仅 +0.38），面板此时不给档位。
 * 样本只有 19 天、样本内校准、无样本外验证。
 *
 * 溢价：不是申购的预测因子（全历史 r=+0.12），但极端高溢价是「套利型申购」的触发器——
 * 溢价 >100bp 的 7 天里，次日申购 >150 亿的有 43%（基线 2.1%）。两种钱要分开看。
 *
 * 数据源：腾讯行情 qt.gtimg.cn（实测 Access-Control-Allow-Origin: *，响应 GBK）
 *   一次请求拿全 10 只核心 ETF + 沪深300，约 7 KB
 *   [3]现价 [4]昨收 [6]成交量(手) [30]时间戳 [32]涨跌幅 [37]成交额(万元)
 *   [78]IOPV(盘中估算净值) [81]昨日净值
 */
(function () {
  const D = window.DASHBOARD_DATA;
  const B = window.INTRADAY_BASE;
  const panel = document.getElementById('rtPanel');
  if (!panel || !D || !D.etfs) return;

  const $ = (s, el = document) => el.querySelector(s);
  const CORE = D.etfs.filter(e => e.tier === 1);
  if (!CORE.length) return;

  const API = 'https://qt.gtimg.cn/q=';
  const IDX = 'sh000300';
  const TICK_MS = 60000;
  const CK_MIN = [600, 630, 660, 690, 810, 840, 870, 900];   // 10:00 … 15:00
  const OPEN_MIN = 570, LUNCH_FROM = 690, LUNCH_TO = 810, CLOSE_MIN = 900;

  const RED = '#c7000b', GREEN = '#0d7a63', BLUE = '#000066', GOLD = '#a8890a';

  /* 品种折叠状态；rtTouched 后不再自动展开，尊重用户手动选择 */
  const rtOpen = new Set();
  let rtTouched = false;
  const rtTable = document.getElementById('rtTable');
  if (rtTable) rtTable.addEventListener('click', e => {
    const tr = e.target.closest('tr.fam-row');
    if (!tr) return;
    rtTouched = true;
    const fam = tr.dataset.fam;
    const open = rtOpen.has(fam);
    if (open) rtOpen.delete(fam); else rtOpen.add(fam);
    rtTable.querySelectorAll(`tr.etf-row[data-fam="${fam}"]`).forEach(r => { r.hidden = open; });
    tr.classList.toggle('open', !open);
    tr.setAttribute('aria-expanded', String(!open));
  });
  const dayFmt = s => s ? `${s.slice(4, 6)}-${s.slice(6, 8)}` : '';

  /* ---------------- 交易时段（北京时间） ---------------- */
  function nowBJ() {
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

  /* ---------------- 基准插值 ---------------- */
  /** 把当前时刻映射到 20 日基准上的同一进度。午休归到 11:30，开盘前为 0。 */
  function baselineAt(arr, mins) {
    if (!arr || !arr.length) return null;
    if (mins <= OPEN_MIN) return 0;
    if (mins >= CLOSE_MIN) return arr[arr.length - 1];
    const t = mins > LUNCH_FROM && mins < LUNCH_TO ? LUNCH_FROM : mins;
    let prevT = OPEN_MIN, prevV = 0;
    for (let i = 0; i < CK_MIN.length; i++) {
      if (t <= CK_MIN[i]) {
        const w = (t - prevT) / (CK_MIN[i] - prevT);
        return prevV + (arr[i] - prevV) * w;
      }
      prevT = CK_MIN[i]; prevV = arr[i];
    }
    return arr[arr.length - 1];
  }

  /* ---------------- 取数 ---------------- */
  function listUrl() {
    const q = CORE.map(e => (e.ex === 'SH' ? 'sh' : 'sz') + e.code);
    return API + q.concat([IDX]).join(',');
  }

  async function fetchQuotes() {
    const res = await fetch(listUrl(), { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = new TextDecoder('gbk').decode(await res.arrayBuffer());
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

  /* ---------------- 档位 ---------------- */
  // 阈值来自 method.html 里那张校准表（29 个交易日，14:30 时点）
  // 只保留有样本支撑的三档：0.6 以上在 19 天样本里一个都没有，原来那两档永远亮不起来
  const TIERS = [
    { max: 0,   txt: '未见超额承接', note: '历史上这类日子当日净申购均值 +57 亿（n=11）', c: GREEN },
    { max: 0.3, txt: '略有超额',     note: '历史上均值 +170 亿（n=6），方向偏多但幅度难判', c: GOLD },
    { max: 1e9, txt: '明显超额',     note: '历史上均值 +647 亿（n=2，样本很少）', c: RED }
  ];
  const READY_MIN = 840;   // 14:00 前统计上不成立，不给档位
  function tierOf(x) {
    if (x == null) return null;
    return TIERS.find(t => x < t.max) || TIERS[TIERS.length - 1];
  }

  /* ---------------- 渲染 ---------------- */
  const hist = [];            // 会话内累积 { t, prem, excess }
  let last = null;

  function render(quotes) {
    const stamp = (quotes[IDX] && quotes[IDX][30]) || '';
    const day = stamp.slice(0, 8);
    const hhmm = stamp.slice(8, 12);
    const mins = hhmm ? (+hhmm.slice(0, 2)) * 60 + (+hhmm.slice(2)) : 0;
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
      const amt = num(f[37]);                      // 万元
      const prem = (price && iopv) ? (price / iopv - 1) * 10000 : null;
      const w = e.aum_last || 0;
      if (prem != null && w > 0) { pSum += prem * w; wSum += w; }
      const amtYi = amt == null ? null : amt / 1e4;   // 万元 → 亿元
      if (amtYi != null) amtSum += amtYi;
      const base = B ? baselineAt((B.by_code || {})[e.code], mins) : null;
      rows.push({
        code: e.code, name: e.name, family: e.family, aum: w, prem: prem, amt: amtYi,
        base: base > 0 ? base : null,
        pulse: (base > 0 && amtYi != null) ? amtYi / base : null
      });
    }
    if (!rows.length) return;

    const wPrem = wSum > 0 ? pSum / wSum : null;
    const idx = quotes[IDX] || [];

    /* --- 放量倍数 --- */
    let etfPulse = null, idxPulse = null, excess = null;
    if (B) {
      const bPool = baselineAt(B.pool, mins);
      if (bPool > 0 && amtSum > 0) etfPulse = amtSum / bPool;
      const idxVol = num(idx[6]);                    // 成交量(手)
      const bIdx = baselineAt(B.index, mins);
      if (bIdx > 0 && idxVol > 0) idxPulse = idxVol / bIdx;
      if (etfPulse != null && idxPulse != null) excess = etfPulse - idxPulse;
    }
    const tier = tierOf(excess);

    /* --- 徽章与时间 --- */
    const st = sessionState();
    const live = (st === 'open' || st === 'pre' || st === 'closing') && tradeDay;
    const badge = $('#rtBadge');
    badge.textContent = tradeDay ? SESSION_TXT[st] : '休市 · 显示最近一个交易日';
    badge.className = 'rt-badge' + (live ? ' on' : '');
    $('#rtTime').textContent = tradeDay
      ? `${hhmm.slice(0, 2)}:${hhmm.slice(2)} 更新 · 每 60 秒`
      : (stamp ? `最后数据 ${dayFmt(day)} ${hhmm.slice(0, 2)}:${hhmm.slice(2)}` : '—');

    /* --- 主结论 --- */
    const verd = $('#rtVerdict');
    if (verd) {
      const preOpen = mins <= OPEN_MIN;
      if (excess == null || mins < READY_MIN) {
        verd.innerHTML = excess == null
          ? `<div class="rt-v-empty">${preOpen ? '开盘后开始计算盘中档位' : '基准数据缺失，只看明细'}</div>`
          : `<div class="rt-v-main">
              <label>盘中超额放量</label>
              <div class="rt-v-num" style="color:#878e9d">${excess > 0 ? '+' : '−'}${Math.abs(excess).toFixed(2)}<em>×</em></div>
              <div class="rt-v-tag" style="color:#878e9d">信号尚未形成</div>
              <div class="rt-v-note">14:00 后才有统计意义：上午的超额放量与当日净申购相关仅 +0.38，14:30 升到 +0.64。</div>
            </div>
            <div class="rt-v-fine">这里只显示原始读数，不给档位；份额盘后才公布。</div>`;
      } else {
        verd.innerHTML = `
        <div class="rt-v-main">
          <label>盘中超额放量 <span class="rt-v-q">推断</span></label>
          <div class="rt-v-num" style="color:${tier.c}">${excess > 0 ? '+' : '−'}${Math.abs(excess).toFixed(2)}<em>×</em></div>
          <div class="rt-v-tag" style="color:${tier.c}">${tier.txt}</div>
          <div class="rt-v-note">${tier.note}</div>
        </div>
        <div class="rt-v-scale">
          ${TIERS.map((t, i) => `<span class="${t === tier ? 'on' : ''}" style="--c:${t.c}">${['&lt;0', '0~0.3', '≥0.3'][i]}</span>`).join('')}
        </div>
        <div class="rt-v-fine">份额盘后才公布，这里给的是压力方向与档位，<b>不是申购金额</b>。</div>`;
      }
    }

    /* --- 指标条 --- */
    const sg = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2);
    const cls = v => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
    const bPool = B ? baselineAt(B.pool, mins) : null;
    $('#rtStrip').innerHTML = [
      { k: '核心池 ETF 放量', v: etfPulse == null ? '—' : etfPulse.toFixed(2) + '×',
        sub: bPool ? `累计 ${amtSum.toFixed(0)} 亿 / 基准 ${bPool.toFixed(0)} 亿` : '基准缺失',
        c: etfPulse == null ? BLUE : (etfPulse > 1.2 ? RED : etfPulse < 0.8 ? GREEN : BLUE) },
      { k: '沪深300 放量', v: idxPulse == null ? '—' : idxPulse.toFixed(2) + '×',
        sub: '同一时刻对比过去 20 日', c: BLUE },
      {
        k: '实时溢价 · 套利压力',
        v: wPrem == null ? '—' : (wPrem > 0 ? '+' : '') + wPrem.toFixed(0) + ' bp',
        sub: wPrem == null ? '按昨日规模加权'
          : wPrem > 100 ? '⚠ 套利窗口：历史上此时次日大额申购概率 43%'
          : wPrem > 50 ? '套利空间打开（>50bp）'
          : '按昨日规模加权；>100bp 才是套利触发区',
        c: wPrem == null ? BLUE : (wPrem > 100 ? RED : wPrem > 50 ? GOLD : GREEN)
      }
    ].map(x => `
      <div class="rt-cell">
        <label>${x.k}</label>
        <div class="v" style="color:${x.c}">${x.v}</div>
        <div class="sub">${x.sub}</div>
      </div>`).join('');

    /* --- 明细表：按品种折叠，默认只展开放量异常的品种 --- */
    const tb = $('#rtTable tbody');
    if (tb) {
      const byFam = new Map();
      for (const r of rows) {
        if (!byFam.has(r.family)) byFam.set(r.family, []);
        byFam.get(r.family).push(r);
      }
      if (!rtTouched) {
        rtOpen.clear();
        for (const [fam, g] of byFam) {
          const b = g.reduce((a, r) => a + (r.base || 0), 0);
          const a = g.reduce((x, r) => x + (r.amt || 0), 0);
          if (b > 0 && a / b > 1.2) rtOpen.add(fam);
        }
      }
      tb.innerHTML = [...byFam.entries()].map(([fam, g]) => {
        const amtF = g.reduce((a, r) => a + (r.amt || 0), 0);
        const baseF = g.reduce((a, r) => a + (r.base || 0), 0);
        const pulseF = baseF > 0 ? amtF / baseF : null;
        let ws = 0, ps = 0;
        for (const r of g) if (r.prem != null && r.aum > 0) { ps += r.prem * r.aum; ws += r.aum; }
        const premF = ws > 0 ? ps / ws : null;
        const open = rtOpen.has(fam);
        return `<tr class="fam-row" data-fam="${fam}" aria-expanded="${open}">
            <td colspan="2"><span class="fam-title">${fam}<em>${g.length} 只</em><i class="fam-caret">▼</i></span></td>
            <td class="num" style="font-family:var(--mono)">${amtF.toFixed(1)}</td>
            <td class="num ${pulseF == null ? '' : pulseF > 1.2 ? 'pos' : pulseF < 0.8 ? 'neg' : ''}">${pulseF == null ? '—' : pulseF.toFixed(2) + '×'}</td>
            <td class="num ${cls(premF)}">${premF == null ? '—' : (premF > 0 ? '+' : '') + premF.toFixed(0)}</td>
          </tr>`
          + g.map(r => `<tr class="etf-row" data-fam="${fam}"${open ? '' : ' hidden'}>
            <td class="mono">${r.code}</td>
            <td>${r.name}</td>
            <td class="num">${r.amt == null ? '—' : r.amt.toFixed(1)}</td>
            <td class="num ${r.pulse == null ? '' : (r.pulse > 1.2 ? 'pos' : r.pulse < 0.8 ? 'neg' : '')}">${r.pulse == null ? '—' : r.pulse.toFixed(2) + '×'}</td>
            <td class="num ${cls(r.prem)}">${r.prem == null ? '—' : (r.prem > 0 ? '+' : '') + r.prem.toFixed(0)}</td>
          </tr>`).join('');
      }).join('');
    }

    /* --- 会话累积曲线 --- */
    if (tradeDay && (excess != null || wPrem != null)) {
      const t = hhmm.slice(0, 2) + ':' + hhmm.slice(2);
      if (!hist.length || hist[hist.length - 1].t !== t) {
        hist.push({ t: t, prem: wPrem == null ? null : +wPrem.toFixed(1),
                    excess: excess == null ? null : +excess.toFixed(2) });
      }
      if (hist.length > 400) hist.shift();
    }
    drawChart();

    last = { wPrem: wPrem, excess: excess, day: day, hhmm: hhmm };
  }


  /* ---------------- 会话曲线：溢价 + 超额放量 ---------------- */
  let chartEl = null;
  function drawChart() {
    const el = $('#chartRtPremium');
    if (!el || !window.Plotly) return;
    if (hist.length < 2) {
      if (!chartEl) el.innerHTML = '<p style="padding:28px 8px;color:#878e9d;font-size:12px">'
        + '曲线从本页打开后开始累积（每 60 秒一个点）。历史形态请用上面的 T-1 图，'
        + '这里的用途是「今天这条走成什么样」。</p>';
      return;
    }
    if (!chartEl) { el.innerHTML = ''; chartEl = el; }
    const xs = hist.map(h => h.t);
    const ex = hist.map(h => h.excess);
    const pr = hist.map(h => h.prem);
    const exMax = Math.max(0.4, ...ex.filter(v => v != null).map(Math.abs)) * 1.15;
    const prMax = Math.max(20, ...pr.filter(v => v != null).map(Math.abs)) * 1.15;

    const traces = [{
      x: xs, y: ex, type: 'bar', name: '超额放量',
      marker: { color: ex.map(v => (v == null ? 'rgba(0,0,102,.25)' : v >= 0.6 ? 'rgba(199,0,11,.55)' : v > 0 ? 'rgba(199,0,11,.28)' : 'rgba(13,122,99,.28)')) },
      yaxis: 'y2',
      hovertemplate: '%{y:+.2f}×<extra>超额放量</extra>'
    }, {
      x: xs, y: pr, type: 'scatter', mode: 'lines', name: '加权溢价',
      line: { color: BLUE, width: 1.8 }, connectgaps: true,
      hovertemplate: '%{y:+.0f} bp<extra>溢价</extra>'
    }];

    Plotly.react(el, traces, {
      margin: { l: 52, r: 52, t: 12, b: 30 },
      paper_bgcolor: '#fff', plot_bgcolor: '#fff',
      font: { family: '-apple-system,PingFang SC,sans-serif', size: 11, color: '#69707f' },
      showlegend: true,
      legend: { orientation: 'h', x: 0, xanchor: 'left', y: 1.1, yanchor: 'bottom', font: { size: 10 } },
      hovermode: 'x unified',
      hoverlabel: { bgcolor: 'rgba(0,0,45,.95)', bordercolor: 'rgba(0,0,45,.95)',
        font: { color: '#e9ecf5', size: 11, family: 'monospace' } },
      xaxis: { type: 'category', showgrid: false, tickfont: { size: 10 }, nticks: 6 },
      yaxis: { range: [-prMax, prMax], gridcolor: '#eef0f3', zeroline: true, zerolinecolor: '#d7dae3',
        ticksuffix: ' bp', tickfont: { size: 10 }, nticks: 5, title: { text: '', font: { size: 10 } } },
      yaxis2: { range: [-exMax, exMax], overlaying: 'y', side: 'right', showgrid: false,
        zeroline: true, zerolinecolor: '#e2e5ec', ticksuffix: '×', tickfont: { size: 10 }, nticks: 5 },
      bargap: 0.35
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
