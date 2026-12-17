'use strict';
/* =========================================================================
   衡策 · 项目财务评估 —— 轻量 SVG 图表
   所有图形均为本项目原创实现，不依赖第三方图表库。
   ========================================================================= */
(function () {
  const COLORS = {
    forest: '#265744',
    forestDeep: '#183b2e',
    moss: '#6f9178',
    clay: '#bf6b4a',
    gold: '#c99b4a',
    ink: '#1f2a24',
    muted: '#778178',
    line: '#ded8c9',
    grid: '#ebe6db',
    paper: '#fbf8f0',
    lightGreen: '#a9bfae',
    red: '#9f4a31',
  };

  const esc = value => String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const fmt = (value) => (value == null || !Number.isFinite(value))
    ? '—'
    : value.toLocaleString('zh-CN', { maximumFractionDigits: 2 });

  const compact = (value) => {
    if (value == null || !Number.isFinite(value)) return '';
    const abs = Math.abs(value);
    if (abs >= 100000000) return (value / 100000000).toFixed(abs >= 1000000000 ? 0 : 1).replace(/\.0$/, '') + '亿';
    if (abs >= 10000) return (value / 10000).toFixed(abs >= 100000 ? 0 : 1).replace(/\.0$/, '') + '万';
    if (abs >= 1000) return value.toLocaleString('zh-CN', { maximumFractionDigits: 0 });
    if (abs === 0) return '0';
    if (abs < 1) return value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
    return value.toLocaleString('zh-CN', { maximumFractionDigits: 1 });
  };

  function niceScale(min, max, count) {
    count = count || 5;
    if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 1, step: 0.25, ticks: [0, 0.25, 0.5, 0.75, 1] };
    min = Math.min(0, min);
    max = Math.max(0, max);
    if (max === min) { max = min + 1; }
    const rough = (max - min) / count;
    const power = Math.pow(10, Math.floor(Math.log10(rough || 1)));
    const norm = rough / power;
    const factor = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
    const step = factor * power;
    const lower = Math.floor(min / step) * step;
    const upper = Math.ceil(max / step) * step;
    const ticks = [];
    for (let v = lower; v <= upper + step / 2; v += step) ticks.push(Math.abs(v) < step / 1e6 ? 0 : v);
    return { min: lower, max: upper, step, ticks };
  }

  const safeNum = v => (Number.isFinite(v) ? v : 0);

  /* ---- 通用坐标系 ---- */
  function makeFrame(opts) {
    const W = opts.width || 760;
    const H = opts.height || 300;
    const M = opts.margin || { top: 25, right: 20, bottom: 42, left: 64 };
    const values = opts.series.flatMap(s => s.values.map(safeNum));
    const scale = niceScale(Math.min(...values), Math.max(...values), 5);
    const plotW = W - M.left - M.right;
    const plotH = H - M.top - M.bottom;
    const y = v => M.top + (scale.max - v) / (scale.max - scale.min) * plotH;
    const n = opts.labels.length;
    const slot = n > 0 ? plotW / n : plotW;
    const x = i => M.left + slot * (i + 0.5);
    let grid = '';
    scale.ticks.forEach(t => {
      const ty = y(t);
      grid += `<line x1="${M.left}" y1="${ty.toFixed(2)}" x2="${(M.left + plotW).toFixed(2)}" y2="${ty.toFixed(2)}" stroke="${t === 0 ? '#bfb7a6' : COLORS.grid}" stroke-width="${t === 0 ? 1.2 : 1}" />`;
      grid += `<text x="${M.left - 10}" y="${(ty + 4).toFixed(2)}" text-anchor="end" font-size="10.5" fill="${COLORS.muted}">${esc(compact(t))}</text>`;
    });
    let xLabels = '';
    const step = Math.max(1, Math.ceil(n / 10));
    opts.labels.forEach((label, i) => {
      if (i % step !== 0 && i !== n - 1) return;
      xLabels += `<text x="${x(i).toFixed(2)}" y="${(H - 18).toFixed(2)}" text-anchor="middle" font-size="10.5" fill="${COLORS.muted}">${esc(label)}</text>`;
    });
    return { W, H, M, scale, plotW, plotH, y, x, n, slot, grid, xLabels, top: M.top, bottom: M.top + plotH, left: M.left, right: M.left + plotW };
  }
  function wrapFrame(frame, body, title, desc) {
    return `<svg class="chart-svg" viewBox="0 0 ${frame.W} ${frame.H}" role="img" aria-label="${esc(title)}" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg">
      <title>${esc(title)}</title><desc>${esc(desc || title)}</desc>
      ${frame.grid}${frame.xLabels}${body}
    </svg>`;
  }
  function addTitle(frame, title, subtitle) {
    return `<text x="${frame.M.left}" y="14" font-size="12" font-weight="700" fill="${COLORS.ink}" font-family="sans-serif">${esc(title)}</text>` +
      (subtitle ? `<text x="${frame.W - frame.M.right}" y="14" text-anchor="end" font-size="10" fill="${COLORS.muted}" font-family="sans-serif">${esc(subtitle)}</text>` : '');
  }
  const legend = (items) => `<div class="chart-legend">${items.map(item =>
    `<span class="legend-item"><i style="background:${item.color};${item.hollow ? 'background:transparent;border:1.5px solid ' + item.color : ''}"></i>${esc(item.label)}</span>`
  ).join('')}</div>`;

  /* ---- 现金流柱 + 累计折线 ---- */
  function cashflow(labels, values, cumulative, opts) {
    opts = opts || {};
    const frame = makeFrame({
      labels, width: 740, height: 300,
      series: [{ values }, { values: cumulative }],
    });
    const { y } = frame;
    const barW = Math.min(30, frame.slot * 0.56);
    let bars = '';
    values.forEach((v, i) => {
      const val = safeNum(v);
      const top = Math.min(y(0), y(val));
      const height = Math.max(1, Math.abs(y(val) - y(0)));
      const color = val >= 0 ? COLORS.forest : COLORS.clay;
      bars += `<rect x="${(frame.x(i) - barW / 2).toFixed(2)}" y="${top.toFixed(2)}" width="${barW.toFixed(2)}" height="${height.toFixed(2)}" rx="2" fill="${color}" opacity="0.88"><title>${esc(labels[i])}：${esc(fmt(val))} 万元</title></rect>`;
    });
    const pts = cumulative.map((v, i) => [frame.x(i), y(safeNum(v))]);
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join(' ');
    let markers = '';
    const markerEvery = Math.max(1, Math.ceil(pts.length / 14));
    pts.forEach((p, i) => {
      if (i % markerEvery !== 0 && i !== pts.length - 1) return;
      markers += `<circle cx="${p[0].toFixed(2)}" cy="${p[1].toFixed(2)}" r="3.1" fill="${COLORS.paper}" stroke="${COLORS.forestDeep}" stroke-width="1.8"><title>${esc(labels[i])} 累计：${esc(fmt(safeNum(cumulative[i])))} 万元</title></circle>`;
    });
    const last = pts[pts.length - 1];
    let endLabel = '';
    if (last) {
      const lv = safeNum(cumulative[cumulative.length - 1]);
      const anchor = last[0] > frame.right - 70 ? 'end' : 'start';
      const lx = anchor === 'end' ? last[0] + 9 : last[0] + 9;
      endLabel = `<text x="${(last[0] + (anchor === 'end' ? 8 : 8)).toFixed(2)}" y="${(last[1] - 8).toFixed(2)}" text-anchor="${anchor}" font-size="10" font-weight="700" fill="${COLORS.forestDeep}">${esc(compact(lv))}</text>`;
    }
    const body = addTitle(frame, opts.title || '净现金流量与累计净现金流', '单位：万元') + bars +
      `<path d="${line}" fill="none" stroke="${COLORS.forestDeep}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />${markers}${endLabel}`;
    return legend([
      { label: '净现金流量', color: COLORS.forest }, { label: '累计净现金流', color: COLORS.forestDeep, hollow: true },
    ]) + wrapFrame(frame, body, opts.title || '现金流图', '柱形表示各年净现金流量，折线表示累计净现金流');
  }

  /* ---- 收入 / 总成本 / 净利润 ---- */
  function revenueCost(labels, revenue, cost, profit) {
    const frame = makeFrame({
      labels, width: 740, height: 300,
      series: [{ values: revenue }, { values: cost }, { values: profit }],
    });
    const { y } = frame;
    const series = [
      { values: revenue, color: COLORS.forest, name: '营业收入' },
      { values: cost, color: COLORS.gold, name: '总成本费用' },
      { values: profit, color: COLORS.clay, name: '净利润' },
    ];
    const each = Math.min(18, frame.slot * 0.24);
    let bars = '';
    series.forEach((s, si) => {
      s.values.forEach((v, i) => {
        const val = safeNum(v);
        const top = Math.min(y(0), y(val));
        const h = Math.max(1, Math.abs(y(val) - y(0)));
        const bx = frame.x(i) - (each * 3 + 6) / 2 + si * (each + 3);
        bars += `<rect x="${bx.toFixed(2)}" y="${top.toFixed(2)}" width="${each.toFixed(2)}" height="${h.toFixed(2)}" rx="2" fill="${s.color}" opacity="0.9"><title>${esc(labels[i])} ${esc(s.name)}：${esc(fmt(val))} 万元</title></rect>`;
      });
    });
    const body = addTitle(frame, '营业收入、总成本费用与净利润', '单位：万元') + bars;
    return legend(series.map(s => ({ label: s.name, color: s.color }))) +
      wrapFrame(frame, body, '收入成本利润图', '分年营业收入、总成本费用和净利润');
  }

  /* ---- 敏感性折线 ---- */
  function sensitivity(labels, series) {
    const frame = makeFrame({
      labels, width: 740, height: 300,
      series: series.map(s => ({ values: s.values })),
      margin: { top: 25, right: 24, bottom: 42, left: 64 },
    });
    const { y } = frame;
    let body = addTitle(frame, '不确定因素变动对全部投资 NPV 的影响', '单位：万元');
    body += `<line x1="${frame.left}" y1="${y(0).toFixed(2)}" x2="${frame.right}" y2="${y(0).toFixed(2)}" stroke="${COLORS.clay}" stroke-width="1" stroke-dasharray="4 4" opacity="0.7" />`;
    const baseIndex = labels.findIndex(l => String(l).replace('%', '') === '100' || l === 1);
    if (baseIndex >= 0) {
      const bx = frame.x(baseIndex);
      body += `<line x1="${bx.toFixed(2)}" y1="${frame.top}" x2="${bx.toFixed(2)}" y2="${frame.bottom}" stroke="#c9c1b1" stroke-dasharray="3 5" />`;
      body += `<text x="${(bx + 5).toFixed(2)}" y="${(frame.top + 11).toFixed(2)}" font-size="9.5" fill="${COLORS.muted}">基准</text>`;
    }
    series.forEach(s => {
      const pts = s.values.map((v, i) => [frame.x(i), y(safeNum(v))]);
      body += `<path d="${pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join(' ')}" fill="none" stroke="${s.color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" />`;
      pts.forEach((p, i) => {
        body += `<circle cx="${p[0].toFixed(2)}" cy="${p[1].toFixed(2)}" r="3.2" fill="${COLORS.paper}" stroke="${s.color}" stroke-width="2"><title>${esc(s.name)} ${esc(labels[i])}：NPV ${esc(fmt(safeNum(s.values[i])))} 万元</title></circle>`;
      });
    });
    return legend(series.map(s => ({ label: s.name, color: s.color }))) +
      wrapFrame(frame, body, '敏感性分析图', '建设投资、经营成本和营业收入在 80% 至 120% 区间变动时 NPV 的走势');
  }

  /* ---- 环形成本结构图 ---- */
  function donut(items, centerLabel, centerValue) {
    const size = 330, cx = 165, cy = 160, r = 96, inner = 64;
    const total = items.reduce((s, it) => s + Math.max(0, safeNum(it.value)), 0);
    let body = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#eee8dc" stroke-width="34" />`;
    if (total > 0) {
      let angle = -Math.PI / 2;
      items.forEach(it => {
        const v = Math.max(0, safeNum(it.value));
        if (v <= 0) return;
        const arc = Math.PI * 2 * v / total;
        const a1 = angle, a2 = angle + arc;
        const large = arc > Math.PI ? 1 : 0;
        const p1 = [cx + r * Math.cos(a1), cy + r * Math.sin(a1)];
        const p2 = [cx + r * Math.cos(a2), cy + r * Math.sin(a2)];
        const q2 = [cx + inner * Math.cos(a2), cy + inner * Math.sin(a2)];
        const q1 = [cx + inner * Math.cos(a1), cy + inner * Math.sin(a1)];
        body += `<path d="M${p1[0].toFixed(2)} ${p1[1].toFixed(2)} A${r} ${r} 0 ${large} 1 ${p2[0].toFixed(2)} ${p2[1].toFixed(2)} L${q2[0].toFixed(2)} ${q2[1].toFixed(2)} A${inner} ${inner} 0 ${large} 0 ${q1[0].toFixed(2)} ${q1[1].toFixed(2)} Z" fill="${it.color}"><title>${esc(it.label)}：${esc(fmt(v))} 万元（${(v / total * 100).toFixed(1)}%）</title></path>`;
        angle = a2;
      });
    }
    body += `<text x="${cx}" y="${cy - 8}" text-anchor="middle" font-size="11" fill="${COLORS.muted}">${esc(centerLabel || '合计')}</text>`;
    body += `<text x="${cx}" y="${cy + 14}" text-anchor="middle" font-size="18" font-weight="700" fill="${COLORS.ink}">${esc(centerValue || fmt(total))}</text>`;
    body += `<text x="${cx}" y="${cy + 31}" text-anchor="middle" font-size="10" fill="${COLORS.muted}">万元</text>`;
    return `<svg class="chart-svg donut-svg" viewBox="0 0 ${size} 320" role="img" aria-label="成本结构图" xmlns="http://www.w3.org/2000/svg"><title>成本结构</title>${body}</svg>`;
  }

  /* ---- 还本付息堆叠柱 ---- */
  function debtService(labels, principal, interest, opts) {
    const frame = makeFrame({
      labels, width: 740, height: 280,
      series: [{ values: principal }, { values: interest }],
      margin: { top: 25, right: 20, bottom: 42, left: 64 },
    });
    const { y } = frame;
    const barW = Math.min(28, frame.slot * 0.55);
    let bars = '';
    labels.forEach((label, i) => {
      const p = Math.max(0, safeNum(principal[i]));
      const it = Math.max(0, safeNum(interest[i]));
      const total = p + it;
      if (total <= 0) return;
      const yP = y(p), yT = y(total);
      const intH = Math.max(0, yP - yT);
      const pTop = yT + intH;
      const pH = Math.max(0, y(0) - pTop);
      bars += `<rect x="${(frame.x(i) - barW / 2).toFixed(2)}" y="${yT.toFixed(2)}" width="${barW.toFixed(2)}" height="${Math.max(1, intH).toFixed(2)}" rx="1.5" fill="${COLORS.clay}" opacity="0.9"><title>${esc(label)} 利息：${esc(fmt(it))} 万元</title></rect>`;
      bars += `<rect x="${(frame.x(i) - barW / 2).toFixed(2)}" y="${pTop.toFixed(2)}" width="${barW.toFixed(2)}" height="${Math.max(1, pH).toFixed(2)}" rx="1.5" fill="${COLORS.forest}" opacity="0.9"><title>${esc(label)} 本金：${esc(fmt(p))} 万元</title></rect>`;
    });
    const body = addTitle(frame, opts && opts.title || '借款本金与利息偿还', '单位：万元') + bars;
    return legend([{ label: '偿还本金', color: COLORS.forest }, { label: '支付利息', color: COLORS.clay }]) +
      wrapFrame(frame, body, '还本付息图', '各年应还本金和利息');
  }

  /* ---- 资金来源与运用 + 累计盈余 ---- */
  function funding(labels, source, use, cumulative) {
    const frame = makeFrame({
      labels, width: 740, height: 290,
      series: [{ values: source }, { values: use }, { values: cumulative }],
      margin: { top: 25, right: 20, bottom: 42, left: 64 },
    });
    const { y } = frame;
    const sColor = COLORS.forest, uColor = COLORS.gold, lColor = COLORS.clay;
    const each = Math.min(15, frame.slot * 0.28);
    let bars = '';
    labels.forEach((label, i) => {
      const src = safeNum(source[i]), us = safeNum(use[i]);
      const topS = Math.min(y(0), y(src)), hS = Math.max(1, Math.abs(y(src) - y(0)));
      const topU = Math.min(y(0), y(us)), hU = Math.max(1, Math.abs(y(us) - y(0)));
      const bx = frame.x(i) - (each * 2 + 4) / 2;
      bars += `<rect x="${bx.toFixed(2)}" y="${topS.toFixed(2)}" width="${each.toFixed(2)}" height="${hS.toFixed(2)}" rx="2" fill="${sColor}" opacity="0.9"><title>${esc(label)} 资金来源：${esc(fmt(src))} 万元</title></rect>`;
      bars += `<rect x="${(bx + each + 4).toFixed(2)}" y="${topU.toFixed(2)}" width="${each.toFixed(2)}" height="${hU.toFixed(2)}" rx="2" fill="${uColor}" opacity="0.9"><title>${esc(label)} 资金运用：${esc(fmt(us))} 万元</title></rect>`;
    });
    const pts = cumulative.map((v, i) => [frame.x(i), y(safeNum(v))]);
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join(' ');
    let markers = '';
    const every = Math.max(1, Math.ceil(pts.length / 12));
    pts.forEach((p, i) => {
      if (i % every !== 0 && i !== pts.length - 1) return;
      markers += `<circle cx="${p[0].toFixed(2)}" cy="${p[1].toFixed(2)}" r="3" fill="${COLORS.paper}" stroke="${lColor}" stroke-width="1.8"><title>${esc(labels[i])} 累计盈余：${esc(fmt(safeNum(cumulative[i])))} 万元</title></circle>`;
    });
    const body = addTitle(frame, '资金来源、运用与累计盈余', '单位：万元') + bars +
      `<path d="${line}" fill="none" stroke="${lColor}" stroke-width="2.1" stroke-linejoin="round" stroke-linecap="round" />${markers}`;
    return legend([
      { label: '资金来源', color: sColor }, { label: '资金运用', color: uColor }, { label: '累计盈余资金', color: lColor, hollow: true },
    ]) + wrapFrame(frame, body, '资金来源与运用图', '各年资金来源、资金运用及累计盈余资金');
  }

  window.HC_CHARTS = { cashflow, revenueCost, sensitivity, donut, debtService, funding, legend, COLORS, fmt, compact, esc };
})();
