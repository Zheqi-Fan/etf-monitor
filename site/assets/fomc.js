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

  (function upcoming() {
    const box = $('#upFlow');
    if (!box) return;
    const HORIZON = 90;
    const items = [];
    meetings.forEach(m => {
      if (m.end < today) return;
      items.push({ start: m.end, name: 'FOMC 决议', type: '美联储',
        sub: m.sep ? '含 SEP 点阵图' : '常规会议', weight: m.sep ? 4 : 3, fixed: true });
    });
    CN.forEach(e => {
      if (e.end < today) return;
      items.push({ start: e.start, name: e.name, type: e.type,
        sub: e.what, weight: e.weight, fixed: e.fixed });
    });
    // 90 天视图只留权重 ≥2 的：LPR 每月都有，放进来会淹掉真正重要的会议
    const soon = items.filter(x => x.weight >= 2 && away(x.start) <= HORIZON)
      .sort((a, b) => a.start < b.start ? -1 : 1);
    const rng = $('#upRange');
    if (rng) rng.textContent = soon.length ? soon[0].start + ' ~ ' + soon[soon.length - 1].start : '—';
    if (!soon.length) { box.innerHTML = '<p class="desc">未来 90 天没有记录在案的会议。</p>'; return; }
    box.innerHTML = soon.map(x => {
      const d = away(x.start), c = TYPE_CN[x.type] || '#69707f';
      const big = x.weight >= 4;
      return `<div class="up${big ? ' up-big' : ''}">
        <span class="up-date">${x.start.slice(5)}<em>${d === 0 ? 'today' : 'D-' + d}</em></span>
        <span class="up-dot" style="background:${c}"></span>
        <span class="up-body">
          <b>${x.name}</b>
          <span class="up-tag" style="color:${c};border-color:${c}">${x.type}</span>
          ${x.fixed ? '' : '<span class="up-est">预计</span>'}
          <em>${x.sub || ''}</em>
        </span>
      </div>`;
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
      const d = away(e.start);
      const w = '★'.repeat(Math.min(e.weight, 5));
      return `<tr${e.weight >= 5 ? ' style="background:#f8f9fd"' : ''}>
        <td class="mono" style="white-space:nowrap">${e.start}${e.start !== e.end ? ' ~ ' + e.end.slice(5) : ''}
          <em class="cn-away">${d === 0 ? '今天' : d > 0 ? 'D-' + d : ''}</em></td>
        <td><b>${e.name}</b></td>
        <td><span class="cn-type" style="color:${c};border-color:${c}">${e.type}</span></td>
        <td style="color:${GOLD};white-space:nowrap;font-size:10px">${w}</td>
        <td style="font-size:11.5px;color:var(--muted)">${e.what}</td>
        <td style="font-size:11px;color:var(--faint)">
          ${e.fixed ? '<b>固定</b>' : '预计'} · ${e.note}</td>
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
      <span class="irr-last">上次：${x.last}</span>
    </div>`).join('');
  })();

})();
