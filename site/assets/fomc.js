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

  // 中国政策事件：权重 ≥4 的（两会、政治局会议、中央经济工作会议）算「定调」，
  // LPR 这类例行读数不进 KPI
  const CN = (F.china && F.china.events) || [];
  const cnNext = CN.filter(e => e.weight >= 4 && e.end >= today)[0] || null;
  if (cnNext) {
    cnNext.away = Math.round((new Date(cnNext.start) - new Date(today)) / 86400000);
  }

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
      { label: '下一个中国定调', v: cnNext ? cnNext.name : '—',
        sub: cnNext ? cnNext.start + '（' + cnNext.away + ' 天后）'
          + (cnNext.fixed ? '' : ' · 预计') : '未来一年内无记录', color: '#8a6f08' },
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


  /* ---------------- 接下来 90 天：外部 + 内部 合并时间线 ---------------- */
  const TYPE_CN = { '定调': '#000066', '货币': '#a8890a', '监管': '#6a4a9c',
    '对外': '#0d7a63', '产业': '#c86e14', '美联储': '#c7000b' };
  const away = d => Math.round((new Date(d) - new Date(today)) / 86400000);
  // 旬窗口可能「已开始但未结束」，直接写 D--2~7 会很难看
  const dSpan = x => {
    const d0 = away(x.start), d1 = away(x.end);
    if (x.exact) return d0 === 0 ? '今天' : (d0 < 0 ? '已过' : 'D-' + d0);
    if (d0 < 0 && d1 >= 0) return '剩 ' + d1 + ' 天';
    return 'D-' + d0 + '~' + d1;
  };

  (function upcoming() {
    const box = $('#upFlow');
    if (!box) return;
    const HORIZON = 180;
    const items = [];
    meetings.forEach(m => {
      if (m.end < today) return;
      items.push({ start: m.end, end: m.end, label: m.end, exact: true,
        name: 'FOMC 决议', type: '美联储', weight: m.sep ? 4 : 3,
        sub: m.sep ? '含 SEP 点阵图' : '常规会议',
        src_name: '美联储', src_url: 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm' });
    });
    CN.forEach(e => {
      if (e.end < today) return;
      items.push(e);
    });
    // 6 个月视图只留权重 ≥2 的：LPR 每月都有，放进来会淹掉真正重要的会议
    const soon = items.filter(x => x.weight >= 2 && away(x.start) <= HORIZON)
      .sort((a, b) => a.start < b.start ? -1 : 1);
    const rng = $('#upRange');
    if (rng) {
      const end = new Date(new Date(today).getTime() + HORIZON * 86400000).toISOString().slice(0, 10);
      rng.textContent = today + ' ~ ' + end;
    }
    if (!soon.length) { box.innerHTML = '<p class="desc">未来 6 个月没有记录在案的会议。</p>'; return; }
    box.innerHTML = soon.map(x => {
      const span = dSpan(x);
      const c = TYPE_CN[x.type] || '#69707f';
      const big = x.weight >= 4;
      return `<div class="up${big ? ' up-big' : ''}">
        <span class="up-date">${x.label}<em>${span}</em></span>
        <span class="up-dot" style="background:${c}"></span>
        <span class="up-body">
          <b>${x.name}</b>
          <span class="up-tag" style="color:${c};border-color:${c}">${x.type}</span>
          ${x.exact ? '' : '<span class="up-est">按惯例</span>'}
          <em>${x.sub || x.what || ''}</em>
          <a class="up-src" href="${x.src_url}" target="_blank" rel="noopener"
             title="${x.src_name}">${x.src_name} &#8599;</a>
        </span>
      </div>`;
    }).join('');
  })();

  /* ---------------- 市场隐含概率 ---------------- */
  (function impliedTable() {
    const tb = $('#fwTable tbody');
    if (!tb) return;
    const block = F.implied || {};
    const rows = block.items || [];
    const rng = $('#fwRange');
    if (rng && rows.length) rng.textContent = rows[0].date + ' – ' + rows[rows.length - 1].date;
    if (!rows.length) {
      tb.innerHTML = '<tr><td colspan="5" class="muted">暂无数据（数据源不可达时保留上一次结果）</td></tr>';
      return;
    }
    const seg = (w, c) => `<span style="display:block;height:9px;width:${Math.max(0, Math.min(100, w))}%;background:${c}"></span>`;
    tb.innerHTML = rows.map(r => {
      const soon = away(r.date);
      const hl = soon >= 0 && soon <= 10;
      return `<tr${hl ? ' style="background:#f8f9fd"' : ''}>
        <td style="white-space:nowrap;font-family:var(--mono);font-size:11.5px;color:var(--ink-2)">
          ${r.date}<em style="font-style:normal;font-size:9.5px;color:var(--faint);margin-left:6px">${soon >= 0 ? 'D-' + soon : '已过'}</em>
        </td>
        <td style="font-family:var(--mono);color:#0d7a63">${r.cut.toFixed(1)}%</td>
        <td style="font-family:var(--mono);color:var(--muted)">${r.hold.toFixed(1)}%</td>
        <td style="font-family:var(--mono);color:#c7000b">${r.hike.toFixed(1)}%</td>
        <td style="min-width:170px">
          <span style="display:flex;gap:1px;width:100%;overflow:hidden;border-radius:2px">
            ${seg(r.cut, '#0d7a63')}${seg(r.hold, '#b9bfd6')}${seg(r.hike, '#c7000b')}
          </span>
        </td>
      </tr>`;
    }).join('');
  })();

  /* ---------------- CME FedWatch 区间分布 ---------------- */
  (function fedwatchTable() {
    const tb = $('#fw2Table tbody');
    if (!tb) return;
    const W = window.FEDWATCH_DATA || {};
    const rows = (W.items || []);
    const M = W.meta || {};
    const rng = $('#fw2Range');
    if (rng && rows.length) rng.textContent = rows[0].date + ' – ' + rows[rows.length - 1].date;
    const px = $('#fw2Px');
    if (px) px.textContent = M.price_date || '—';
    if (!rows.length) {
      tb.innerHTML = '<tr><td colspan="4" class="muted">暂无数据（未安装 pyfedwatch 或合约价格不可达时保留上一次结果）</td></tr>';
      return;
    }
    // 所有出现过的档位，按 bp 升序，用作配色与图例
    const bps = Array.from(new Set(rows.flatMap(r => (r.dist || []).map(x => x.bp)))).sort((a, b) => a - b);
    const shade = bp => {
      const i = bps.indexOf(bp);
      const t = bps.length > 1 ? i / (bps.length - 1) : 0.5;
      // 低档（宽松）偏绿，高档（紧缩）偏红
      const hue = 160 - 160 * t;
      return `hsl(${hue} 48% 46%)`;
    };
    tb.innerHTML = rows.map(r => {
      const soon = away(r.date);
      const hl = soon >= 0 && soon <= 10;
      const segs = (r.dist || []).map(x =>
        `<i title="${x.range} · ${x.p.toFixed(2)}%" style="display:block;height:9px;`
        + `width:${Math.max(0.6, Math.min(100, x.p))}%;background:${shade(x.bp)}"></i>`).join('');
      const legend = (r.dist || []).map(x =>
        `${x.range} <b style="color:${shade(x.bp)}">${x.p.toFixed(1)}%</b>`).join(' · ');
      return `<tr${hl ? ' style="background:#f8f9fd"' : ''}>
        <td style="white-space:nowrap;font-family:var(--mono);font-size:11.5px;color:var(--ink-2)">
          ${r.date}<em style="font-style:normal;font-size:9.5px;color:var(--faint);margin-left:6px">${soon >= 0 ? 'D-' + soon : '已过'}</em>
        </td>
        <td style="white-space:nowrap"><b>${r.mode_range}</b>%</td>
        <td style="font-family:var(--mono);color:var(--ink-2)">${r.mode_p.toFixed(1)}%</td>
        <td style="min-width:200px">
          <span style="display:flex;gap:1px;width:100%;overflow:hidden;border-radius:2px">${segs}</span>
          <span style="display:block;margin-top:3px;font-size:10px;color:var(--faint);line-height:1.5">${legend}</span>
        </td>
      </tr>`;
    }).join('');
  })();

  /* ---------------- 中国会议日历 ---------------- */
  (function chinaTable() {
    const tb = $('#cnTable tbody');
    if (!tb) return;
    const rows = CN.filter(e => e.end >= today).slice(0, 40);
    const rng = $('#cnRange');
    if (rng && rows.length) rng.textContent = rows[0].start.slice(0, 4) + ' – ' + rows[rows.length - 1].start.slice(0, 4);
    if (!rows.length) { tb.innerHTML = '<tr><td colspan="6" class="muted">无数据</td></tr>'; return; }
    tb.innerHTML = rows.map(e => {
      const c = TYPE_CN[e.type] || '#69707f';
      const w = '★'.repeat(Math.min(e.weight, 5));
      return `<tr${e.weight >= 5 ? ' style="background:#f8f9fd"' : ''}>
        <td style="white-space:nowrap">
          <span class="cn-when ${e.exact ? 'cn-exact' : ''}">${e.label}</span>
          <em class="cn-away">${dSpan(e)}</em>
        </td>
        <td><b>${e.name}</b></td>
        <td><span class="cn-type" style="color:${c};border-color:${c}">${e.type}</span></td>
        <td style="color:${GOLD};white-space:nowrap;font-size:10px">${w}</td>
        <td style="font-size:11.5px;color:var(--muted)">${e.what}</td>
        <td style="font-size:11px;color:var(--faint)">
          ${e.exact ? '确切' : '按惯例'} · ${e.note}<br>
          <a class="cn-src" href="${e.src_url}" target="_blank" rel="noopener">${e.src_name} &#8599;</a>
        </td>
      </tr>`;
    }).join('');
  })();

  /* ---------------- 不定期会议 ---------------- */
  (function irregular() {
    const box = $('#cnIrregular');
    if (!box) return;
    const list = (F.china && F.china.irregular) || [];
    box.innerHTML = list.map(x => `<div class="irr-row">
      <div class="irr-head">
        <b>${x.name}</b>
        <span class="irr-cycle">${x.cycle}</span>
      </div>
      <p>${x.what}</p>
      <span class="irr-last">上次：${x.last}
        <a class="cn-src" href="${x.src_url}" target="_blank" rel="noopener">${x.src_name} &#8599;</a>
      </span>
    </div>`).join('');
  })();

})();
