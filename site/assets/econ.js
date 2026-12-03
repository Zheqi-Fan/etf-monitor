/* ETF 资金流监测 · 经济数据日历渲染 */
(function () {
  const E = window.ECON_DATA;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));

  const BLUE = '#000066', GOLD = '#a8890a', RED = '#c7000b', GREEN = '#0d7a63';
  // 页面上的时间都是北京时间，取「今天」也要按北京时间算，否则凌晨 0–8 点会错一天
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);

  if (!E) {
    $$('.econ-empty').forEach(e => { e.hidden = false; });
    return;
  }
  const events = E.events || [];
  const m = E.meta || {};

  const asof = $('#econAsOf');
  if (asof) asof.textContent = m.generated_at || '—';
  const until = $('#econUntil');
  if (until) until.textContent = m.sched_until || '—';

  /* ---------------- KPI ---------------- */
  const future = events.filter(e => e.date_bj >= today);
  const nxt = future[0];
  const kp = $('#econKpis');
  if (kp) {
    const items = [
      { label: '下一项核心数据', v: nxt ? nxt.cat : '—',
        sub: nxt ? nxt.date_bj + ' ' + nxt.time_bj : '', color: BLUE },
      { label: '距今', v: (m.days_to_next === null || m.days_to_next === undefined) ? '—' : m.days_to_next + ' 天',
        sub: nxt ? nxt.title.slice(0, 22) : '', color: GOLD },
      { label: '未来已知事件', v: future.length + ' 项',
        sub: '八类核心数据合计', color: '#5b7cc4' },
      { label: '未来两周高影响', v: (m.week_high || 0) + ' 项',
        sub: '★ 级别，14 天内', color: RED },
      { label: '下一个中国数据',
        v: (() => { const c = (E.china || {}).events || [];
                    const f = c.find(e => e.date >= today); return f ? f.title : '—'; })(),
        sub: (() => { const c = (E.china || {}).events || [];
                      const f = c.find(e => e.date >= today);
                      return f ? f.date + ' ' + (f.time || '') + ' · ' + f.ref_month + ' 数据' : ''; })(),
        color: GREEN },
    ];
    kp.innerHTML = items.map(k => `
      <div class="kpi" style="border-top:2px solid ${k.color}">
        <label>${k.label}</label>
        <div class="v">${k.v}</div>
        <div class="sub"><span>${k.sub}</span></div>
      </div>`).join('');
  }

  /* ---------------- 日历 ---------------- */
  const shown = events.filter(e => e.date_bj >= today);
  const rng = $('#econRange');
  if (rng && shown.length) {
    const a = shown[0].date_bj.slice(0, 7), b = shown[shown.length - 1].date_bj.slice(0, 7);
    rng.textContent = a === b ? a : a + ' – ' + b;   // 只有一个月时不写成 2026-12 – 2026-12
  }
  const cnt = $('#econCount'), spn = $('#econSpan');
  if (cnt) cnt.textContent = shown.length + ' 项';
  if (spn) spn.textContent = shown.length ? '未来 ' + shown[0].date_bj + ' 起' : '暂无';
  const tb = $('#econTable tbody');
  // 预期/前值只有 ForexFactory 当周成功抓到才有；长期抓不到就把这两列收起，不留一排「—」
  const fcFilled = shown.filter(e => e.forecast).length;
  const showFc = shown.length > 0 && fcFilled >= Math.max(3, Math.round(shown.length * 0.15));
  if (!showFc) {
    const ths = $$('#econTable thead th');
    if (ths.length === 8) { ths[5].hidden = true; ths[6].hidden = true; }
  }
  if (tb) {
    if (!shown.length) {
      tb.innerHTML = `<tr><td colspan="${showFc ? 8 : 6}" class="muted">暂无未来事件</td></tr>`;
    } else {
      tb.innerHTML = shown.map(e => {
        const isNext = nxt && e.date === nxt.date && e.cat === nxt.cat;
        const imp = (e.importance === 'High' || e.importance === '高')
          ? '<b style="color:' + GOLD + '">★</b>' : '—';
        const src = e.confirmed ? e.source : `<span style="color:var(--faint)">${e.source}</span>`;
        const fcCells = showFc
          ? `<td class="num">${e.forecast || '—'}</td><td class="num">${e.previous || '—'}</td>`
          : '';
        return `<tr${isNext ? ' style="background:#f4f6fd"' : ''}>
          <td class="mono">${e.date_bj}</td>
          <td class="mono">${e.time_bj}</td>
          <td>${e.title}</td>
          <td>${e.cat}</td>
          <td>${imp}</td>
          ${fcCells}
          <td style="font-size:11px;color:var(--muted)">${src}</td>
        </tr>`;
      }).join('');
    }
  }

  /* ---------------- 中国发布日历 ---------------- */
  (function china() {
    const C = E.china || {};
    const list = (C.events || []).filter(e => e.date >= today);
    const rng = $('#cnRange');
    if (rng && list.length) {
      const a = list[0].date.slice(0, 7), b = list[list.length - 1].date.slice(0, 7);
      rng.textContent = a === b ? a : a + ' – ' + b;
    }
    const cnt = $('#cnCount'), spn = $('#cnSpan');
    if (cnt) cnt.textContent = list.length + ' 项';
    if (spn) spn.textContent = C.year ? C.year + ' 年日程' : '';
    const foot = $('#cnFoot');
    if (foot && C.year) {
      const all = (C.events || []).length;
      foot.textContent = '2026 年官方日程共 ' + all + ' 条，已发布 '
        + (all - list.length) + ' 条。「上次公布」来自 Tushare，仅 CPI / PPI / PMI 有。';
    }
    const tb = $('#cnTable tbody');
    if (!tb) return;
    if (!list.length) {
      const why = C.note ? '（' + C.note + '）' : '';
      tb.innerHTML = '<tr><td colspan="7" class="muted">未来没有已公布的中国发布日程' + why
        + '——国家统计局通常在 12 月底公布次年的全年日程，届时自动更新。</td></tr>';
      return;
    }
    // 「上次公布」只在够多事件有时才占一列，避免一排破折号
    const withLast = list.filter(e => e.last).length;
    const showLast = withLast >= 3;
    if (!showLast) {
      const ths = $$('#cnTable thead th');
      if (ths.length === 7) ths[6].hidden = true;
    }
    const star = w => (w >= 5 ? '★★★' : w >= 4 ? '★★' : w >= 3 ? '★' : '·');
    tb.innerHTML = list.map((e, i) => {
      const isNext = i === 0;
      const last = e.last ? `${e.last.month.slice(0, 4)}-${e.last.month.slice(4)}：${e.last.text}` : '—';
      return `<tr${isNext ? ' style="background:#f4f6fd"' : ''}>
        <td class="mono">${e.date}</td>
        <td class="mono">${e.time || '—'}</td>
        <td>${e.title}${e.what ? `<span style="display:block;font-size:11px;color:var(--faint)">${e.what}</span>` : ''}</td>
        <td>${e.cat}</td>
        <td style="color:${GOLD};white-space:nowrap">${star(e.weight)}</td>
        <td class="mono">${e.ref_month}</td>
        ${showLast ? `<td class="num">${last}</td>` : ''}
      </tr>`;
    }).join('');
  })();

  /* ---------------- 来源说明 ---------------- */
  const notes = $('#econNotes');
  if (notes) {
    const cats = m.cats || {};
    const catLine = Object.keys(cats).length
      ? Object.entries(cats).map(([k, v]) => `${k} ${v} 项`).join(' · ')
      : '—';
    const base = [
      `收录范围：${catLine}。其余发布（ISM、消费者信心、JOLTS、初请等）一律不收。`,
      ...(m.notes || []),
    ];
    if (!showFc && !(m.notes || []).some(t => /ForexFactory/i.test(t))) {
      base.push('本次构建未取到 ForexFactory 的预期/前值（该站点限流），'
        + '因此表格暂时不显示这两列；日期本身来自官方日程，不受影响。');
    }
    notes.innerHTML = base.map(t => `<li>${t}</li>`).join('');
  }
})();
