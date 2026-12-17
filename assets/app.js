'use strict';
/* =========================================================================
   衡策 · 项目财务评估 —— 应用层
   参数录入、自动保存、报告渲染与导出。
   ========================================================================= */
(function () {
  const DATA = window.PFE_DATA;
  const E = window.HC_ENGINE;
  const C = window.HC_CHARTS;
  const { DEFAULTS, CASE_PRESETS, RULES } = DATA;
  const OPT = E.OPTION_LABELS;
  const STORAGE_KEY = 'hengce-eval-v1';
  const clone = value => JSON.parse(JSON.stringify(value));
  const $ = id => document.getElementById(id);
  const esc = C.esc;

  const fmt = (v, d) => (v == null || !Number.isFinite(v) ? '—' : E.fmt(v, d == null ? 2 : d));
  const fmtPct = (v, d) => (v == null || !Number.isFinite(v) ? '—' : E.pct(v, d == null ? 2 : d));
  const safeNum = v => (Number.isFinite(v) ? v : null);

  /* ============================== 模块定义 ============================== */
  const SECTIONS = [
    {
      id: 'basic', title: '项目基本情况', tab: '基本情况',
      subtitle: '先定义项目与计算期，让后面的每一个数字都有共同的坐标。',
      summarize: s => `${s.buildYears} 年建设 · ${s.opYears} 年运营`,
    },
    {
      id: 'load', title: '生产负荷', tab: '生产负荷',
      subtitle: '以设计产能为 100%，逐年负荷决定营业收入与经营成本的爬坡节奏。',
      summarize: s => {
        const arr = (s.load || []).filter(Number.isFinite);
        if (!arr.length) return '尚未设置负荷';
        const avg = arr.reduce((a, b) => a + b, 0) / arr.length;
        return `第 1 年 ${fmtPct(arr[0], 0)} → 末年 ${fmtPct(arr[arr.length - 1], 0)} · 平均 ${fmtPct(avg, 0)}`;
      },
    },
    {
      id: 'investment', title: '建设投资', tab: '建设投资',
      subtitle: '工程费用、其他费用与预备费共同构成项目建设投资。',
      summarize: (s, M) => (M ? `建设投资 ${fmt(M.conInv)} 万元` : '等待有效参数'),
    },
    {
      id: 'financing', title: '资金筹措', tab: '资金筹措',
      subtitle: '安排建设期各年的投资来源、借款比例与还款方式。',
      summarize: (s, M) => (M ? `长期借款 ${fmt(M.ltP0)} 万元` : '等待有效参数'),
    },
    {
      id: 'depreciation', title: '折旧与摊销', tab: '折旧摊销',
      subtitle: '将长期资产的价值，按期计入成本，也决定期末余值。',
      summarize: s => `折旧 ${s.depYears} 年 · 残值 ${fmtPct(s.salvageRate, 0)}`,
    },
    {
      id: 'cost', title: '经营成本', tab: '经营成本',
      subtitle: '原材料、燃料动力、工资、修理费和其他费用，随负荷联动。',
      summarize: (s, M) => (M ? `正常年经营成本 ${fmt(M.opcY[M.normalY])} 万元` : '等待有效参数'),
    },
    {
      id: 'revenue', title: '收入与税金', tab: '收入税金',
      subtitle: '从含税售价出发，换算收入，并计算增值税及附加税费。',
      summarize: (s, M) => (M ? `正常年营业收入 ${fmt(M.revY[M.normalY])} 万元` : '等待有效参数'),
    },
    {
      id: 'working', title: '流动资金', tab: '流动资金',
      subtitle: '周转天数决定日常经营占用的资金，及其借款安排。',
      summarize: (s, M) => (M ? `期末流动资金 ${fmt(M.wcY[s.opYears - 1])} 万元` : '等待有效参数'),
    },
    {
      id: 'profit', title: '利润分配', tab: '利润分配',
      subtitle: '在收入、成本与税金之间，留出净利润与各项积累。',
      summarize: s => `所得税 ${fmtPct(s.incomeTax, 0)} · 公积 ${fmtPct(s.surplusR, 0)}`,
    },
    {
      id: 'tax', title: '所得税率与亏损结转', tab: '所得税率',
      subtitle: '为个别年度设置优惠税率，并选择亏损弥补方式。',
      summarize: s => {
        const n = (s.incomeTaxRates || []).filter(v => v != null).length;
        return `${n} / ${s.opYears} 年设置特别税率`;
      },
    },
    {
      id: 'benchmark', title: '评价基准', tab: '评价基准',
      subtitle: '最后确认计算口径、折现率与回收期基准，随后生成报告。',
      summarize: s => `i0 ${fmtPct(s.i0, 2)} · ${OPT.caliber[s.caliber] || '—'}`,
    },
  ];

  /* ============================== 运行状态 ============================== */
  let state = E.normalizeState(clone(DEFAULTS));
  let activeSection = 0;
  let currentView = 'input';
  let reportData = null;
  let currentM = null;
  let saveTimer = null;
  let liveTimer = null;
  let toastTimer = null;
  let modalResolver = null;
  let modalLastFocus = null;
  let savedMeta = null;
  let initialized = false;
  let exportBusy = false;

  /* ============================== 小工具 ============================== */
  const idSafe = key => String(key).replace(/[^a-zA-Z0-9_-]/g, '-');
  const optionPairs = obj => Object.entries(obj).map(([value, label]) => ({ value, label }));
  const clamp01 = v => Math.min(1, Math.max(0, v));
  const pctWidth = v => `${(Math.max(0, v) * 100).toFixed(1)}%`;

  function inputNumber(value, kind) {
    if (value == null || !Number.isFinite(value)) return '';
    const n = kind === 'pct' ? value * 100 : value;
    if (Math.abs(n) < 1e-12) return '0';
    return String(parseFloat(n.toPrecision(12)));
  }

  function parseControl(el) {
    const kind = el.dataset.kind || 'text';
    const nullable = el.dataset.nullable === 'true';
    if (kind === 'text') return el.value;
    const raw = String(el.value).trim();
    if (raw === '') return nullable ? null : NaN;
    const n = Number(raw);
    if (!Number.isFinite(n)) return NaN;
    return kind === 'pct' ? n / 100 : n;
  }

  function formatDateTime(date) {
    try {
      return new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(date).replace(/\//g, '-');
    } catch (error) {
      return date.toLocaleString();
    }
  }

  function safeModel(raw) {
    try {
      return E.computeModel(E.normalizeState(raw));
    } catch (error) {
      return null;
    }
  }

  /* ============================== 字段生成 ============================== */
  function field(o) {
    const kind = o.kind || 'num';
    const raw = state[o.key];
    const id = o.id || ('f-' + idSafe(o.key));
    const isSelect = !!o.select;
    const type = o.inputType || (kind === 'text' ? 'text' : 'number');
    const val = o.inputType === 'date' ? (raw || '') : (isSelect ? raw : (kind === 'text' ? (raw == null ? '' : raw) : inputNumber(raw, kind)));
    const attrs = [
      `id="${id}"`,
      `data-key="${esc(o.key)}"`,
      `data-kind="${esc(kind)}"`,
      o.nullable ? 'data-nullable="true"' : '',
      o.required ? 'required' : '',
      o.disabled ? 'disabled' : '',
      `type="${type}"`,
      !isSelect && type === 'number' ? 'step="any" inputmode="decimal" autocomplete="off"' : '',
      isSelect ? '' : `value="${esc(val)}"`,
      o.placeholder ? `placeholder="${esc(o.placeholder)}"` : '',
      o.max != null ? `max="${o.max}"` : '',
      o.min != null ? `min="${o.min}"` : '',
    ].filter(Boolean).join(' ');

    const shell = isSelect
      ? `<div class="input-shell"><select ${attrs}>${(o.options || []).map(opt =>
          `<option value="${esc(opt.value)}" ${String(opt.value) === String(raw) ? 'selected' : ''}>${esc(opt.label)}</option>`).join('')}</select></div>`
      : `<div class="input-shell"><input ${attrs}>${o.unit ? `<span class="input-suffix">${esc(o.unit)}</span>` : ''}</div>`;

    return `<div class="field ${o.span && o.span > 1 ? 'span-' + o.span : ''}" data-field="${esc(o.key)}">
      <label class="field-label" for="${id}"><span>${esc(o.label)}${o.required ? '<span class="req">*</span>' : ''}${o.nullable ? '<span class="optional">可留空</span>' : ''}</span></label>
      ${shell}
      ${o.hint ? `<div class="field-hint">${o.hint}</div>` : ''}
      <div class="field-error"></div>
    </div>`;
  }

  function segmentedField(key, label, options, o) {
    o = o || {};
    return `<div class="field ${o.span && o.span > 1 ? 'span-' + o.span : ''}" data-field="${esc(key)}">
      <div class="field-label"><span>${esc(label)}</span></div>
      <div class="segmented" role="group" aria-label="${esc(label)}">
        ${options.map(opt => `<button type="button" class="segment ${String(state[key]) === String(opt.value) ? 'is-active' : ''}" data-enum="${esc(key)}" data-value="${esc(opt.value)}" aria-pressed="${String(state[key]) === String(opt.value)}">${esc(opt.label)}</button>`).join('')}
      </div>
      ${o.hint ? `<div class="segmented-hint">${o.hint}</div>` : ''}
      <div class="field-error"></div>
    </div>`;
  }

  function dynYearField(array, index, value, o) {
    o = o || {};
    const key = `${array}.${index}`;
    const id = 'f-' + idSafe(key);
    const kind = o.kind || 'pct';
    const label = o.label || `第 ${index + 1} 年`;
    return `<div class="field year-field" data-field="${esc(key)}">
      <label for="${id}">${esc(label)}${o.note ? `<small>${esc(o.note)}</small>` : ''}</label>
      <div class="input-shell">
        <input id="${id}" type="number" step="any" inputmode="decimal" autocomplete="off"
          data-array="${esc(array)}" data-index="${index}" data-kind="${esc(kind)}"
          ${o.nullable ? 'data-nullable="true"' : ''} value="${esc(kind === 'pct' ? inputNumber(value, 'pct') : (value == null ? '' : value))}"
          ${o.placeholder ? `placeholder="${esc(o.placeholder)}"` : ''}>
        <span class="input-suffix">${esc(o.unit || '%')}</span>
      </div>
      <div class="field-error"></div>
    </div>`;
  }

  /* ============================== 各模块主体 ============================== */
  function bodyBasic() {
    const s = state;
    return `<div class="form-group">
      <div class="group-label">项目识别</div>
      <div class="field-grid">
        ${field({ key: 'projName', label: '项目名称', kind: 'text', span: 2, required: true, placeholder: '例如：某新能源材料项目', hint: '将显示在报告封面。' })}
        ${field({ key: 'projPlace', label: '项目所在地', kind: 'text', placeholder: '例如：四川省某县', hint: '可填写市、县、园区或具体地址。' })}
        ${field({ key: 'industryKey', label: '所属行业', select: true, options: RULES.industries.map(i => ({ value: i.key, label: i.name })), hint: '用于匹配行业基准与复核提示。' })}
        ${field({ key: 'province', label: '所在省份', select: true, options: RULES.provinces.map(p => ({ value: p, label: p })), hint: '用于校验地区相关参数。' })}
        ${field({ key: 'location', label: '纳税人所在地', select: true, options: RULES.locationCategories.map(l => ({ value: l.key, label: l.name })), hint: '用于匹配城建税税率，选定后会同步到“收入与税金”。' })}
        ${field({ key: 'reportOrg', label: '编制单位', kind: 'text', placeholder: '例如：XX 咨询有限公司', hint: '显示在报告封面。' })}
        ${field({ key: 'reportNo', label: '报告编号', kind: 'text', placeholder: '例如：HC-2026-001', hint: '正式出具前请核对编号。' })}
        ${field({ key: 'reportDate', label: '编制日期', kind: 'text', inputType: 'date', hint: '显示在报告封面。' })}
      </div>
    </div>
    <div class="form-group">
      <div class="group-label">计算期</div>
      <div class="year-fields">
        ${field({ key: 'buildYears', label: '建设期', kind: 'int', unit: '年', required: true, hint: '1–10 年；调整后会同步各年投资分配与借款比例。', min: 1, max: 10 })}
        ${field({ key: 'opYears', label: '运营期', kind: 'int', unit: '年', required: true, hint: '1–30 年；调整后会同步生产负荷与分年税率。', min: 1, max: 30 })}
      </div>
      <p class="group-note">计算期决定所有分年参数的长度与现金流折现期数。调整年份时，已有分年数据会尽量保留，新增年份按默认规律补齐。</p>
    </div>`;
  }

  function bodyLoad() {
    const arr = state.load || [];
    return `<div class="form-group">
      <div class="load-viz">
        <div class="load-viz-head"><strong>负荷曲线</strong><span>横轴为运营年 · 柱高 = 生产负荷</span></div>
        <div class="load-bars" aria-hidden="true">
          ${arr.map((v, i) => `<div class="load-bar-col">
            <div class="load-bar-track"><div class="load-bar-fill" data-load-bar="${i}" style="height:${Math.max(2, clamp01(Number(v) || 0) * 100)}%"></div></div>
            <div class="load-bar-label">${i + 1}</div>
          </div>`).join('')}
        </div>
      </div>
      <div class="dynamic-grid">
        ${arr.map((v, i) => dynYearField('load', i, v, { label: `第 ${i + 1} 年`, note: i === 0 ? '投产' : (i === 1 ? '爬坡' : (i === arr.length - 1 ? '末年' : '运营')) })).join('')}
      </div>
      <div class="inline-actions">
        <button type="button" class="chip-button" data-action="fill-load-ramp"><svg class="icon icon-xs"><use href="#i-trend"/></svg>按 60 / 80 / 100% 填充</button>
        <button type="button" class="chip-button" data-action="fill-load-full"><svg class="icon icon-xs"><use href="#i-plus"/></svg>全部设为 100%</button>
      </div>
    </div>
    <p class="group-note">生产负荷以设计产能为 100%，会影响营业收入、经营成本、流动资金和税金。满负荷年通常用于计算正常年指标与盈亏平衡点。</p>`;
  }

  function engPreview(M) {
    const items = M
      ? [
          { label: '工程费用', value: M.gEng, note: '建筑 / 设备 / 安装' },
          { label: '其他费用', value: M.gOther, note: '土地 / 开办 / 专利' },
          { label: '预备费', value: M.rsv, note: '基本 + 涨价' },
          { label: '建设投资', value: M.conInv, note: '含税口径前', accent: true },
        ]
      : [
          { label: '工程费用', value: null }, { label: '其他费用', value: null }, { label: '预备费', value: null }, { label: '建设投资', value: null, accent: true },
        ];
    return items.map(it => `<div class="preview-item ${it.accent ? 'is-accent' : ''}">
      <span>${esc(it.label)}</span><strong>${it.value == null ? '—' : fmt(it.value)}</strong><small>${esc(it.note || '万元')}</small>
    </div>`).join('');
  }

  function bodyInvestment(M) {
    const s = state;
    const rows = s.engItems.map((it, i) => {
      const build = (Number(it.qty) || 0) * (Number(it.price) || 0) / 10000;
      const equip = Number(it.equip) || 0;
      const inst = equip * (1 - (Number(s.freightRate) || 0)) * (Number(s.instRate) || 0);
      const total = build + equip + inst;
      return `<tr data-field="engItems.${i}">
        <td><input class="table-input name" type="text" data-eng-field="name" data-eng-index="${i}" value="${esc(it.name)}" aria-label="第 ${i + 1} 项工程名称"></td>
        <td><input class="table-input" type="number" step="any" data-eng-field="qty" data-eng-index="${i}" value="${esc(inputNumber(Number(it.qty), 'num'))}" aria-label="第 ${i + 1} 项工程量"></td>
        <td><input class="table-input" type="number" step="any" data-eng-field="price" data-eng-index="${i}" value="${esc(inputNumber(Number(it.price), 'num'))}" aria-label="第 ${i + 1} 项单价"></td>
        <td><input class="table-input" type="number" step="any" data-eng-field="equip" data-eng-index="${i}" value="${esc(inputNumber(Number(it.equip), 'num'))}" aria-label="第 ${i + 1} 项设备购置费"></td>
        <td class="num calc eng-row-total" data-eng-total="${i}">${fmt(total)}</td>
        <td><button type="button" class="table-del" data-action="del-eng" data-index="${i}" ${s.engItems.length <= 1 ? 'disabled' : ''} aria-label="删除第 ${i + 1} 项"><svg class="icon icon-sm"><use href="#i-trash"/></svg></button></td>
      </tr>`;
    }).join('');

    return `<div class="form-group">
      <div class="group-label">工程费用明细</div>
      <div class="table-toolbar">
        <span class="table-toolbar-note">工程量 × 单价 ÷ 10000 = 建筑工程费；设备购置费与安装费按费率另行计算。</span>
        <button type="button" class="chip-button" data-action="add-eng"><svg class="icon icon-xs"><use href="#i-plus"/></svg>新增工程项</button>
      </div>
      <div class="data-table-wrap" data-field="engItems">
        <table class="data-table">
          <thead><tr><th>项目名称</th><th>工程量</th><th>单价（元）</th><th>设备购置费（万元）</th><th class="num">工程费用（万元）</th><th></th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="preview-strip" id="investmentPreview">${engPreview(M)}</div>
    </div>
    <div class="form-group">
      <div class="group-label">其他费用</div>
      <div class="field-grid">
        ${field({ key: 'landFee', label: '土地征用费', kind: 'num', unit: '万元', hint: '土地征用及拆迁补偿等，一次计入建设投资。' })}
        ${field({ key: 'startupFee', label: '开办费', kind: 'num', unit: '万元', hint: '按摊销年限分期摊入成本。' })}
        ${field({ key: 'patentFee', label: '专利及技术使用费', kind: 'num', unit: '万元', hint: '按摊销年限分期摊入成本。' })}
      </div>
    </div>
    <div class="form-group">
      <div class="group-label">费率参数</div>
      <div class="field-grid">
        ${field({ key: 'instRate', label: '安装费率', kind: 'pct', unit: '%', hint: '安装费 = 设备购置费 ×（1 − 运杂费率）× 安装费率。' })}
        ${field({ key: 'freightRate', label: '设备运杂费率', kind: 'pct', unit: '%', hint: '按设备原价的一定比例计取。' })}
        ${field({ key: 'basicRsv', label: '基本预备费率', kind: 'pct', unit: '%', hint: '以工程费用与其他费用之和为基数。' })}
        ${field({ key: 'priceRsv', label: '涨价预备费率', kind: 'pct', unit: '%', hint: '以工程费用为基数。' })}
      </div>
    </div>`;
  }

  function splitCard(key, title, caption, note, isDistribution) {
    const arr = state[key] || [];
    const sum = arr.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
    const totalText = isDistribution ? fmtPct(sum, 0) : fmtPct(arr.length ? sum / arr.length : 0, 1);
    const warn = isDistribution && Math.abs(sum - 1) > 0.0005;
    return `<div class="split-card" data-split-card="${key}">
      <div class="split-head"><strong>${esc(title)}</strong><span>${esc(caption)} <em data-split-total>${totalText}</em></span></div>
      <div class="split-items">
        ${arr.map((v, i) => dynYearField(key, i, v, { label: `第 ${i + 1} 年` })).join('')}
      </div>
      ${isDistribution ? `<div class="split-bar" data-split-bar>${arr.map(v => `<span style="width:${sum > 0 ? pctWidth((Number(v) || 0) / sum) : '0%'}"></span>`).join('')}</div>` : ''}
      <div class="split-foot"><span>${esc(note)}</span><span data-split-warning class="${warn ? 'is-warn' : ''}">${isDistribution ? (warn ? '合计不等于 100%，将按权重归一化' : '已按权重归一化') : '各年比例可分别设置'}</span></div>
    </div>`;
  }

  function bodyFinancing() {
    return `<div class="form-group">
      <div class="group-label">建设期资金分配</div>
      <div class="split-grid">
        ${splitCard('invSplit', '各年建设投资占比', '合计', '按权重归一化后分配到各年', true)}
        ${splitCard('loanRatio', '各年借款比例', '平均', '各年建设投资中由长期借款解决的比例', false)}
      </div>
    </div>
    <div class="form-group">
      <div class="group-label">借款与偿还</div>
      <div class="field-grid">
        ${field({ key: 'ltRate', label: '长期借款利率', kind: 'pct', unit: '%', hint: '用于计算建设期利息和运营期利息。' })}
        ${field({ key: 'repayYears', label: '借款偿还年限', kind: 'int', unit: '年', hint: `从投产第 1 年起算，不能超过运营期 ${state.opYears} 年。` })}
        ${segmentedField('repayMethod', '还款方式', optionPairs(OPT.repayMethod), { hint: '' })}
        ${segmentedField('buildIntMode', '建设期利息计息方式', optionPairs(OPT.buildIntMode), { span: 3, hint: '现行评估惯例按当年借款半年计息；全年计息多用于对照原表口径。' })}
      </div>
    </div>
    <p class="group-note">建设期利息资本化计入长期借款本金；运营期利息计入总成本费用。流动资金借款按年末余额随流动资金需求变化。</p>`;
  }

  function bodyDepreciation() {
    return `<div class="form-group">
      <div class="group-label">固定资产与无形资产</div>
      <div class="field-grid">
        ${field({ key: 'depYears', label: '固定资产折旧年限', kind: 'int', unit: '年', hint: '房屋建筑物与设备均按直线法折旧。' })}
        ${field({ key: 'salvageRate', label: '折旧残值率', kind: 'pct', unit: '%', hint: '固定资产净残值占原值的比例。' })}
        ${field({ key: 'assetRecoveryRatio', label: '期末资产净回收比例', kind: 'pct', unit: '%', hint: '现行规范口径下期末固定资产余值的回收比例；通常为 100%。' })}
        ${field({ key: 'landDepYears', label: '土地折旧年限', kind: 'int', unit: '年', hint: '土地征用费按该年限平均摊销。' })}
        ${field({ key: 'patentAmortYears', label: '无形资产摊销年限', kind: 'int', unit: '年', hint: '专利及技术使用费按该年限平均摊销。' })}
        ${field({ key: 'startupAmortYears', label: '开办费摊销年限', kind: 'int', unit: '年', hint: '开办费按该年限平均摊销。' })}
      </div>
    </div>
    <p class="group-note">折旧与摊销在运营期内按整年计提，不设残年，折旧年限超过运营期的部分自然延续到项目期末。处置或回收时，按账面余值计入期末现金流。</p>`;
  }

  function bodyCost() {
    return `<div class="form-group">
      <div class="group-label">产量与单位成本</div>
      <div class="field-grid">
        ${field({ key: 'designQty', label: '年设计产量', kind: 'num', unit: '吨/年', hint: '100% 生产负荷下的设计产量。' })}
        ${field({ key: 'unitMat', label: '单位原材料成本', kind: 'num', unit: '元/吨', hint: '满负荷时单位产品耗用的原材料成本。' })}
        ${field({ key: 'unitFuel', label: '单位燃料动力成本', kind: 'num', unit: '元/吨', hint: '满负荷时单位产品耗用的燃料动力成本。' })}
        ${field({ key: 'staff', label: '员工人数', kind: 'int', unit: '人', hint: '非负整数。' })}
        ${field({ key: 'wage', label: '人均年工资福利', kind: 'num', unit: '万元/人·年', hint: '含工资、奖金、社保与福利。' })}
      </div>
    </div>
    <div class="form-group">
      <div class="group-label">修理费与其他费用</div>
      <div class="field-grid">
        ${field({ key: 'repairRate', label: '修理费率', kind: 'pct', unit: '%', hint: '以当年折旧费为基数，随负荷联动。' })}
        ${field({ key: 'otherRate', label: '其他费用综合费率', kind: 'pct', unit: '%', hint: '以材料、燃料、工资和修理费之和为基数。' })}
      </div>
    </div>
    <p class="group-note">经营成本 = 原材料 + 燃料动力 + 工资福利 + 修理费 + 其他费用；各项均随生产负荷折算。折旧、摊销和利息支出另计入总成本费用。</p>`;
  }

  function bodyRevenue() {
    return `<div class="form-group">
      <div class="group-label">价格与流转税</div>
      <div class="field-grid">
        ${field({ key: 'price', label: '产品含税单价', kind: 'num', unit: '万元/吨', hint: '按设计产量单位计列；现行规范口径下会换算为不含税收入。' })}
        ${segmentedField('vatMethod', '增值税计税方式', optionPairs(OPT.vatMethod), { hint: '简易计税下进项税额不得抵扣，按征收率计算。' })}
        ${field({ key: 'vatRate', label: '增值税率 / 征收率', kind: 'pct', unit: '%', hint: '一般计税常用 13%、9%、6%；简易计税通常为 3%。' })}
        ${field({ key: 'matVatRate', label: '原材料进项税率', kind: 'pct', unit: '%', nullable: true, placeholder: '留空 = 增值税率', hint: '留空则沿用增值税率；简易计税下不抵扣进项税。' })}
        ${field({ key: 'fuelVatRate', label: '燃料动力进项税率', kind: 'pct', unit: '%', nullable: true, placeholder: '留空 = 增值税率', hint: '留空则沿用增值税率；简易计税下不抵扣进项税。' })}
        ${field({ key: 'cityTax', label: '城市维护建设税率', kind: 'pct', unit: '%', hint: '市区 7% · 县城/镇 5% · 其他 1%。 <button type="button" class="text-button" data-action="sync-city-tax">按所在地同步</button>' })}
        ${field({ key: 'eduTax', label: '教育费附加及地方教育附加', kind: 'pct', unit: '%', hint: '教育费附加 3% + 地方教育附加 2%，默认合计 5%。' })}
      </div>
    </div>
    <p class="group-note">增值税与附加税以现行规范口径计算；附加税 = 应纳增值税 ×（城建税率 + 教育附加率）。原表对照口径下营业收入按含税口径计入。</p>`;
  }

  function bodyWorking() {
    return `<div class="form-group">
      <div class="group-label">周转天数</div>
      <div class="field-grid">
        ${field({ key: 'dAr', label: '应收账款周转天数', kind: 'num', unit: '天', hint: '按全年 360 天折算。' })}
        ${field({ key: 'dMat', label: '原材料周转天数', kind: 'num', unit: '天' })}
        ${field({ key: 'dFuel', label: '燃料周转天数', kind: 'num', unit: '天' })}
        ${field({ key: 'dWip', label: '在产品周转天数', kind: 'num', unit: '天' })}
        ${field({ key: 'dFg', label: '产成品周转天数', kind: 'num', unit: '天' })}
        ${field({ key: 'dCash', label: '现金周转天数', kind: 'num', unit: '天' })}
        ${field({ key: 'dAp', label: '应付账款周转天数', kind: 'num', unit: '天' })}
      </div>
      <p class="group-note">流动资金需求随生产负荷和成本、收入变化；期末尚未收回的流动资金在项目结束年回收。</p>
    </div>
    <div class="form-group">
      <div class="group-label">流动资金借款</div>
      <div class="field-grid">
        ${field({ key: 'wcLoanRate', label: '流动资金借款利率', kind: 'pct', unit: '%', hint: '按年初借款余额计息。' })}
        ${field({ key: 'wcLoanRatio', label: '流动资金借款比例', kind: 'pct', unit: '%', hint: '占流动资金的比例，其余由项目资本金解决。' })}
      </div>
    </div>`;
  }

  function bodyProfit() {
    return `<div class="form-group">
      <div class="group-label">所得税与利润分配</div>
      <div class="field-grid">
        ${field({ key: 'incomeTax', label: '企业所得税率', kind: 'pct', unit: '%', hint: '统一所得税率；分年优惠税率请在下一模块设置。' })}
        ${field({ key: 'surplusR', label: '法定盈余公积比例', kind: 'pct', unit: '%', hint: '按当年净利润（正数）计提。' })}
        ${field({ key: 'welfareR', label: '公益金比例', kind: 'pct', unit: '%', hint: '按当年净利润（正数）计提。' })}
      </div>
    </div>
    <p class="group-note">净利润 = 利润总额 − 所得税；亏损年度不计提盈余公积和公益金。盈余公积与公益金比例合计不能超过 100%。</p>
    <p class="group-note">需要为个别年度设置优惠所得税率？<button type="button" class="text-button" data-action="goto-section" data-section-index="9">前往“所得税率”模块</button></p>`;
  }

  function bodyTax() {
    const rates = state.incomeTaxRates || [];
    const base = state.incomeTax;
    return `<div class="form-group">
      <div class="group-label">亏损结转</div>
      ${segmentedField('taxLossMode', '亏损弥补方式', optionPairs(OPT.taxLossMode), { span: 3, hint: '选择“5 年亏损结转”时，当期亏损可在以后 5 个纳税年度内弥补；现行规范口径下有效。' })}
    </div>
    <div class="form-group">
      <div class="group-label">分年所得税率</div>
      <p class="group-note">留空则适用“利润分配”模块的统一所得税率 <strong>${fmtPct(base, 0)}</strong>。需要时可为特定运营年填写特别税率，例如高新技术企业优惠年度。</p>
      <div class="dynamic-grid">
        ${rates.map((v, i) => dynYearField('incomeTaxRates', i, v, { nullable: true, placeholder: `统一 ${fmtPct(base, 0)}` })).join('')}
      </div>
      <div class="inline-actions">
        <button type="button" class="chip-button" data-action="clear-tax-rates"><svg class="icon icon-xs"><use href="#i-reset"/></svg>全部留空（沿用统一税率）</button>
      </div>
    </div>`;
  }

  function bodyBenchmark() {
    return `<div class="form-group">
      <div class="group-label">计算口径</div>
      <div class="field-grid cols-2">
        ${segmentedField('caliber', '评价口径', optionPairs(OPT.caliber), { hint: '现行规范口径：融资前剔除建设期利息，资本金现金流计入全部利息与流动资金借款本金偿还；原表对照口径用于复现参考表格。' })}
        ${segmentedField('cashFlowTiming', '现金流时点', optionPairs(OPT.cashFlowTiming), { hint: '年初投入：建设投资发生在第 1 年年初；年末归集：建设投资从第 1 年年末开始折现。' })}
      </div>
    </div>
    <div class="form-group">
      <div class="group-label">折现率与回收期基准</div>
      <div class="field-grid">
        ${field({ key: 'i0', label: '财务基准收益率', kind: 'pct', unit: '%', hint: '全部投资税后现金流的折现率，也是 IRR 的评价基准。' })}
        ${field({ key: 'i0Pre', label: '融资前基准收益率', kind: 'pct', unit: '%', nullable: true, placeholder: '留空 = i0', hint: '留空则沿用 i0。' })}
        ${field({ key: 'i0Equity', label: '资本金基准收益率', kind: 'pct', unit: '%', nullable: true, placeholder: '留空 = i0', hint: '留空则沿用 i0。' })}
        ${field({ key: 'ptBase', label: '静态回收期基准', kind: 'num', unit: '年', nullable: true, placeholder: '留空 = 待复核', hint: '留空时该指标标记为“待复核”。' })}
        ${field({ key: 'pdBase', label: '动态回收期基准', kind: 'num', unit: '年', nullable: true, placeholder: '留空 = 待复核', hint: '留空时该指标标记为“待复核”。' })}
      </div>
    </div>
    <p class="group-note">所有基准都应与项目所在行业、资本成本和风险水平相匹配。生成报告后仍可返回这里修改，再重新生成。</p>`;
  }

  const BODY = {
    basic: bodyBasic, load: bodyLoad, investment: bodyInvestment, financing: bodyFinancing,
    depreciation: bodyDepreciation, cost: bodyCost, revenue: bodyRevenue, working: bodyWorking,
    profit: bodyProfit, tax: bodyTax, benchmark: bodyBenchmark,
  };

  /* ============================== 表单渲染 ============================== */
  function renderPreviews() {
    // 预置案例的下拉由 JS 生成。
    const list = $('presetList');
    if (list) {
      list.innerHTML = Object.entries(CASE_PRESETS).map(([key, preset], index) => `<button type="button" class="preset-item" data-preset="${esc(key)}" role="menuitem">
        <span class="preset-badge">${String(index + 1).padStart(2, '0')}</span>
        <span><strong>${esc(preset.label)}<span class="preset-tag">${esc(preset.tag)}</span></strong><small>${esc(preset.description)}</small></span>
      </button>`).join('');
    }
  }

  function renderTabs() {
    const nav = $('inputNav');
    if (!nav) return;
    nav.innerHTML = SECTIONS.map((section, index) => `<button type="button" class="section-tab ${index === activeSection ? 'is-active' : ''}" role="tab" aria-selected="${index === activeSection}" data-section-index="${index}">
      <span class="tab-no">${String(index + 1).padStart(2, '0')}</span>${esc(section.tab)}
    </button>`).join('');
    centerActiveTab();
  }

  function centerActiveTab() {
    const nav = $('inputNav');
    const tab = nav && nav.querySelector('.section-tab.is-active');
    if (nav && tab) nav.scrollTo({ left: Math.max(0, tab.offsetLeft - nav.clientWidth / 2 + tab.offsetWidth / 2), behavior: 'smooth' });
  }

  function renderForm() {
    const root = $('formRoot');
    if (!root) return;
    const M = safeModel(state);
    const section = SECTIONS[activeSection];
    const summary = section.summarize(state, M) || '—';
    const last = activeSection === SECTIONS.length - 1;
    root.innerHTML = `<section class="form-card" data-section="${section.id}" aria-labelledby="sectionTitle">
      <header class="section-heading">
        <div class="module-number">${String(activeSection + 1).padStart(2, '0')}</div>
        <div class="section-heading-copy">
          <span class="section-kicker">STEP ${String(activeSection + 1).padStart(2, '0')} / ${SECTIONS.length}</span>
          <h2 id="sectionTitle">${esc(section.title)}</h2>
          <p>${esc(section.subtitle)}</p>
        </div>
        <div class="section-summary" title="${esc(summary)}"><i class="summary-dot"></i><span data-section-summary>${esc(summary)}</span></div>
      </header>
      <div class="section-body">${BODY[section.id](M)}</div>
      <footer class="form-footer">
        <span class="form-footer-note"><svg class="icon icon-sm"><use href="#i-shield"/></svg>修改会自动保存至当前浏览器</span>
        <div class="form-footer-actions">
          <button type="button" class="btn btn-ghost" data-action="prev-section" ${activeSection === 0 ? 'disabled' : ''}><svg class="icon icon-sm"><use href="#i-arrow-left"/></svg><span>上一模块</span></button>
          ${last
            ? `<button type="button" class="btn btn-primary" data-action="generate"><svg class="icon icon-sm"><use href="#i-spark"/></svg><span>生成评估报告</span></button>`
            : `<button type="button" class="btn btn-primary" data-action="next-section"><span>下一模块</span><svg class="icon icon-sm"><use href="#i-arrow-right"/></svg></button>`}
        </div>
      </footer>
    </section>`;
    renderTabs();
  }

  /* ============================== 实时测算与摘要 ============================== */
  function updateSnapshot(M) {
    const values = {
      snapConInv: M ? fmt(M.conInv) : '—',
      snapTotalInv: M ? fmt(M.totalInv) : '—',
      snapCapital: M ? fmt(M.capTotal) : '—',
      snapNpv: M ? fmt(M.ind.ai.npv) : '—',
    };
    Object.entries(values).forEach(([id, text]) => {
      const node = $(id);
      if (node) node.textContent = text;
    });
    const npvNode = $('snapNpv');
    if (npvNode) npvNode.classList.toggle('is-negative', !!(M && Number.isFinite(M.ind.ai.npv) && M.ind.ai.npv < 0));
  }

  function updateSectionSummary(M) {
    const node = document.querySelector('[data-section-summary]');
    if (!node) return;
    const text = SECTIONS[activeSection].summarize(state, M) || '—';
    node.textContent = text;
    const holder = node.closest('.section-summary');
    if (holder) holder.title = text;
  }

  function refreshInvestmentPreview(M) {
    const node = $('investmentPreview');
    if (node) node.innerHTML = engPreview(M);
  }

  function refreshLoadBars() {
    const arr = state.load || [];
    const bars = document.querySelectorAll('[data-load-bar]');
    bars.forEach((bar, i) => {
      const v = clamp01(Number(arr[i]) || 0);
      bar.style.height = Math.max(2, v * 100) + '%';
    });
  }

  function refreshSplitUI() {
    document.querySelectorAll('[data-split-card]').forEach(card => {
      const key = card.dataset.splitCard;
      const arr = state[key] || [];
      const sum = arr.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
      const total = card.querySelector('[data-split-total]');
      const warn = card.querySelector('[data-split-warning]');
      if (key === 'invSplit') {
        if (total) total.textContent = fmtPct(sum, 0);
        const bar = card.querySelector('[data-split-bar]');
        if (bar) {
          [...bar.children].forEach((span, i) => {
            span.style.width = sum > 0 ? pctWidth((Number(arr[i]) || 0) / sum) : '0%';
          });
        }
        const bad = Math.abs(sum - 1) > 0.0005;
        if (warn) {
          warn.textContent = bad ? '合计不等于 100%，将按权重归一化' : '已按权重归一化';
          warn.classList.toggle('is-warn', bad);
        }
      } else {
        if (total) total.textContent = fmtPct(arr.length ? sum / arr.length : 0, 1);
      }
    });
  }

  function refreshLive() {
    const M = safeModel(state);
    currentM = M;
    updateSnapshot(M);
    updateSectionSummary(M);
    refreshInvestmentPreview(M);
    refreshLoadBars();
    refreshSplitUI();
  }

  function scheduleLiveRefresh() {
    clearTimeout(liveTimer);
    liveTimer = setTimeout(refreshLive, 120);
  }

  /* ============================== 保存 ============================== */
  function readStorage() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || !parsed.state) return null;
      return parsed;
    } catch (error) {
      return null;
    }
  }

  function hydrateState(saved) {
    if (!saved || !saved.state) return false;
    try {
      state = E.normalizeState(Object.assign(clone(DEFAULTS), saved.state));
      activeSection = Number.isInteger(saved.activeSection) && saved.activeSection >= 0 && saved.activeSection < SECTIONS.length ? saved.activeSection : 0;
      savedMeta = saved;
      return true;
    } catch (error) {
      return false;
    }
  }

  function persistState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ state, activeSection, savedAt: Date.now(), version: 1 }));
      return true;
    } catch (error) {
      return false;
    }
  }

  function setSaveState(status, time) {
    const stateEl = $('saveState');
    const textEl = $('saveText');
    if (!stateEl || !textEl) return;
    stateEl.classList.toggle('is-saving', status === 'saving');
    stateEl.classList.toggle('is-error', status === 'error');
    if (status === 'saving') textEl.textContent = '保存中…';
    else if (status === 'error') textEl.textContent = '当前浏览器无法保存';
    else textEl.textContent = '已自动保存' + (time ? ' · ' + time : '');
  }

  function scheduleSave() {
    setSaveState('saving');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const ok = persistState();
      if (ok) setSaveState('saved', new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }));
      else setSaveState('error');
    }, 420);
  }

  function persistNow() {
    clearTimeout(saveTimer);
    const ok = persistState();
    if (ok) setSaveState('saved', new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }));
    else setSaveState('error');
  }

  /* ============================== 输入与变更 ============================== */
  function updateFromControl(el) {
    const key = el.dataset.key;
    if (el.dataset.array) {
      const arr = state[el.dataset.array];
      if (!Array.isArray(arr)) return;
      arr[Number(el.dataset.index)] = parseControl(el);
      return;
    }
    if (el.dataset.engField) {
      const i = Number(el.dataset.engIndex);
      if (!state.engItems[i]) return;
      const fieldName = el.dataset.engField;
      state.engItems[i][fieldName] = fieldName === 'name' ? el.value : parseControl(el);
      return;
    }
    if (key) {
      if (key === 'industryKey') {
        state.industryKey = el.value;
        state.projIndustry = (RULES.industries.find(i => i.key === state.industryKey) || {}).name || '';
      } else if (key === 'location') {
        state.location = el.value;
      } else {
        state[key] = parseControl(el);
      }
    }
  }

  function applyYearStructure() {
    if (Number.isInteger(state.buildYears) && state.buildYears >= 1 && state.buildYears <= 10) {
      state.invSplit = E.resizeArr(state.invSplit, state.buildYears, 0);
      state.loanRatio = E.resizeArr(state.loanRatio, state.buildYears, 0.5);
    }
    if (Number.isInteger(state.opYears) && state.opYears >= 1 && state.opYears <= 30) {
      state.load = E.resizeArr(state.load, state.opYears, i => (i === 0 ? 0.6 : i === 1 ? 0.8 : 1));
      state.incomeTaxRates = E.resizeArr(state.incomeTaxRates, state.opYears, () => null);
      if (Number.isFinite(state.repayYears) && state.repayYears > state.opYears) state.repayYears = state.opYears;
    }
  }

  function clearErrors(el) {
    const fieldEl = el && el.closest ? el.closest('[data-field]') : null;
    if (fieldEl) {
      fieldEl.classList.remove('has-error');
      const err = fieldEl.querySelector('.field-error');
      if (err) err.textContent = '';
    }
    hideFormAlert();
  }

  function hideFormAlert() {
    const alert = $('formAlert');
    if (alert) {
      alert.hidden = true;
      alert.innerHTML = '';
    }
  }

  function handleFormInput(e) {
    const el = e.target && e.target.closest ? e.target.closest('input, select') : null;
    if (!el || !$('formRoot').contains(el)) return;
    updateFromControl(el);
    clearErrors(el);
    if (el.dataset.array === 'load') refreshLoadBars();
    if (el.dataset.engField) refreshEngCellTotals();
    scheduleLiveRefresh();
    scheduleSave();
  }

  function handleFormChange(e) {
    const el = e.target && e.target.closest ? e.target.closest('input, select') : null;
    if (!el || !$('formRoot').contains(el)) return;
    const key = el.dataset.key;
    updateFromControl(el);
    if (el.tagName === 'SELECT') {
      if (key === 'location') {
        const loc = RULES.locationCategories.find(l => l.key === state.location);
        if (loc) {
          state.cityTax = loc.cityTax;
          showToast(`已按纳税人所在地将城建税税率匹配为 ${fmtPct(loc.cityTax, 0)}`);
        }
      }
      clearErrors(el);
      refreshLive();
      scheduleSave();
      return;
    }
    if (key === 'buildYears' || key === 'opYears') {
      applyYearStructure();
      renderForm();
      refreshLive();
      scheduleSave();
    }
  }

  function refreshEngCellTotals() {
    const s = state;
    s.engItems.forEach((it, i) => {
      const build = (Number(it.qty) || 0) * (Number(it.price) || 0) / 10000;
      const equip = Number(it.equip) || 0;
      const inst = equip * (1 - (Number(s.freightRate) || 0)) * (Number(s.instRate) || 0);
      const cell = document.querySelector(`[data-eng-total="${i}"]`);
      if (cell) cell.textContent = fmt(build + equip + inst);
    });
  }

  /* ============================== 动作 ============================== */
  function focusFieldAtEnd() {
    const list = $('formRoot').querySelectorAll('.table-input.name');
    const last = list[list.length - 1];
    if (last) setTimeout(() => { last.focus({ preventScroll: false }); }, 30);
  }

  function handleFormClick(e) {
    const seg = e.target.closest('[data-enum]');
    if (seg) {
      const key = seg.dataset.enum;
      state[key] = seg.dataset.value;
      hideFormAlert();
      renderForm();
      refreshLive();
      persistNow();
      const active = [...$('formRoot').querySelectorAll(`[data-enum="${key}"]`)].find(b => b.dataset.value === seg.dataset.value);
      if (active) active.focus({ preventScroll: true });
      return;
    }

    const actionEl = e.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;

    if (action === 'add-eng') {
      if (state.engItems.length >= 200) { showToast('工程明细最多 200 项'); return; }
      state.engItems.push({ name: '新增工程', qty: 0, price: 0, equip: 0 });
      hideFormAlert();
      renderForm();
      refreshLive();
      persistNow();
      focusFieldAtEnd();
      return;
    }
    if (action === 'del-eng') {
      if (state.engItems.length <= 1) return;
      const i = Number(actionEl.dataset.index);
      state.engItems.splice(i, 1);
      hideFormAlert();
      renderForm();
      refreshLive();
      persistNow();
      showToast('已删除工程项');
      return;
    }
    if (action === 'fill-load-ramp' || action === 'fill-load-full') {
      state.load = Array.from({ length: state.opYears }, (_, i) => {
        if (action === 'fill-load-full') return 1;
        return i === 0 ? 0.6 : i === 1 ? 0.8 : 1;
      });
      renderForm();
      refreshLive();
      persistNow();
      showToast(action === 'fill-load-full' ? '已将各年生产负荷设为 100%' : '已按 60 / 80 / 100% 填充生产负荷');
      return;
    }
    if (action === 'clear-tax-rates') {
      state.incomeTaxRates = Array.from({ length: state.opYears }, () => null);
      renderForm();
      refreshLive();
      persistNow();
      showToast('已清空分年特别税率，沿用统一税率');
      return;
    }
    if (action === 'sync-city-tax') {
      const loc = RULES.locationCategories.find(l => l.key === state.location);
      if (loc) {
        state.cityTax = loc.cityTax;
        renderForm();
        refreshLive();
        persistNow();
        showToast(`已按所在地将城建税税率同步为 ${fmtPct(loc.cityTax, 0)}`);
      }
      return;
    }
    if (action === 'goto-section') {
      gotoSection(Number(actionEl.dataset.sectionIndex) || 0);
      return;
    }
    if (action === 'prev-section') { gotoSection(activeSection - 1); return; }
    if (action === 'next-section') { gotoSection(activeSection + 1); return; }
    if (action === 'generate') { generateReport(); return; }
  }

  function gotoSection(index, opts) {
    opts = opts || {};
    if (index < 0 || index >= SECTIONS.length) return;
    activeSection = index;
    hideFormAlert();
    renderForm();
    refreshLive();
    persistNow();
    if (opts.scroll !== false) scrollToFormTop();
  }

  function scrollToFormTop() {
    const target = document.querySelector('.form-card');
    if (!target) return;
    const top = target.getBoundingClientRect().top + window.scrollY - 92;
    window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }

  /* ============================== 校验错误定位 ============================== */
  function sectionForIssue(key) {
    if (!key) return 0;
    if (key.startsWith('load')) return 1;
    if (key.startsWith('engItems') || ['landFee', 'startupFee', 'patentFee', 'instRate', 'freightRate', 'basicRsv', 'priceRsv'].includes(key)) return 2;
    if (key.startsWith('invSplit') || key.startsWith('loanRatio') || ['ltRate', 'repayYears', 'repayMethod', 'buildIntMode'].includes(key)) return 3;
    if (['depYears', 'salvageRate', 'assetRecoveryRatio', 'landDepYears', 'patentAmortYears', 'startupAmortYears'].includes(key)) return 4;
    if (['designQty', 'unitMat', 'unitFuel', 'staff', 'wage', 'repairRate', 'otherRate'].includes(key)) return 5;
    if (['price', 'vatMethod', 'vatRate', 'matVatRate', 'fuelVatRate', 'cityTax', 'eduTax'].includes(key)) return 6;
    if (['dAr', 'dMat', 'dFuel', 'dWip', 'dFg', 'dCash', 'dAp', 'wcLoanRate', 'wcLoanRatio'].includes(key)) return 7;
    if (['incomeTax', 'surplusR', 'welfareR'].includes(key)) return 8;
    if (key.startsWith('incomeTaxRates') || ['taxLossMode'].includes(key)) return 9;
    if (['caliber', 'cashFlowTiming', 'i0', 'i0Pre', 'i0Equity', 'ptBase', 'pdBase'].includes(key)) return 10;
    return 0;
  }

  function showIssue(issue) {
    const index = sectionForIssue(issue.key);
    activeSection = index;
    renderForm();
    refreshLive();
    const alert = $('formAlert');
    if (alert) {
      alert.hidden = false;
      alert.innerHTML = `<svg class="icon icon-sm"><use href="#i-alert"/></svg><span>${esc(issue.message)}</span>`;
    }
    const fields = [...document.querySelectorAll('#formRoot [data-field]')];
    const target = fields.find(el => el.dataset.field === issue.key || issue.key.startsWith(el.dataset.field + '.') || el.dataset.field.startsWith(issue.key + '.'));
    if (target) {
      target.classList.add('has-error');
      const err = target.querySelector('.field-error');
      if (err) err.textContent = issue.message;
    }
    let focusTarget = null;
    const engMatch = /^engItems\.(\d+)\.(name|qty|price|equip)$/.exec(issue.key || '');
    if (engMatch) focusTarget = document.querySelector(`[data-eng-index="${engMatch[1]}"][data-eng-field="${engMatch[2]}"]`);
    const arrMatch = /^(load|invSplit|loanRatio|incomeTaxRates)\.(\d+)$/.exec(issue.key || '');
    if (arrMatch) focusTarget = document.querySelector(`[data-array="${arrMatch[1]}"][data-index="${arrMatch[2]}"]`);
    if (!focusTarget && target) focusTarget = target.querySelector('input, select, button');
    if (!focusTarget) focusTarget = document.querySelector(`#formRoot [data-key="${issue.key}"]`);
    setTimeout(() => {
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (focusTarget) focusTarget.focus({ preventScroll: true });
    }, 40);
  }

  /* ============================== 案例与重置 ============================== */
  function stateIsDefault() {
    return JSON.stringify(state) === JSON.stringify(E.normalizeState(clone(DEFAULTS)));
  }

  function applyPreset(key) {
    const preset = CASE_PRESETS[key];
    if (!preset) return;
    closeAllDropdowns();
    const apply = () => {
      state = E.normalizeState(Object.assign(clone(DEFAULTS), clone(preset.data)));
      activeSection = 0;
      reportData = null;
      hideFormAlert();
      renderForm();
      refreshLive();
      persistNow();
      showToast(`已载入案例：${preset.label}`);
    };
    if (stateIsDefault()) apply();
    else openConfirm({
      title: '载入案例',
      text: `将用“${preset.label}”的参数替换当前录入内容，是否继续？`,
      okText: '载入案例',
    }).then(ok => { if (ok) apply(); });
  }

  function resetToDefault() {
    closeAllDropdowns();
    const apply = () => {
      state = E.normalizeState(clone(DEFAULTS));
      activeSection = 0;
      reportData = null;
      hideFormAlert();
      renderForm();
      refreshLive();
      persistNow();
      showToast('已恢复基准案例参数');
    };
    if (stateIsDefault()) { apply(); return; }
    openConfirm({
      title: '恢复默认参数',
      text: '当前录入的全部参数将被清空并恢复为基准案例，是否继续？',
      okText: '恢复默认',
    }).then(ok => { if (ok) apply(); });
  }

  /* ============================== 视图与路由 ============================== */
  function setView(view, opts) {
    opts = opts || {};
    if (view === 'report' && !reportData) view = 'input';
    currentView = view;
    const inputView = $('viewInput');
    const reportView = $('viewReport');
    if (inputView) inputView.hidden = view !== 'input';
    if (reportView) reportView.hidden = view !== 'report';
    const topGenerate = $('btnTopGenerate');
    const back = $('btnBackToInput');
    const exportDropdown = $('exportDropdown');
    if (topGenerate) topGenerate.hidden = view !== 'input';
    if (back) back.hidden = view !== 'report';
    if (exportDropdown) exportDropdown.hidden = view !== 'report';
    const crumb = $('crumbCurrent');
    if (crumb) crumb.textContent = view === 'report' ? '评估报告' : '参数录入';
    document.querySelectorAll('.side-link').forEach(link => link.classList.toggle('is-active', link.dataset.view === view));
    document.title = view === 'report' && reportData
      ? `${reportData.state.projName} · 评估报告 · 衡策`
      : '衡策 · 项目财务评估';
    closeSidebar();
    closeAllDropdowns();
    if (opts.push !== false) {
      const hash = view === 'report' ? '#report' : '#input';
      if (window.location.hash !== hash) {
        try { history.pushState({ view }, '', hash); } catch (error) { window.location.hash = hash; }
      }
    }
    if (opts.scroll !== false) window.scrollTo({ top: 0, behavior: 'auto' });
    if (view === 'report') updateTocActive();
  }

  function switchView(view) {
    if (view === 'report') {
      if (currentView === 'report' && reportData) return;
      generateReport(true);
    } else if (view === 'input') {
      if (currentView === 'input') return;
      setView('input');
    }
  }

  function syncFromLocation() {
    const wantReport = window.location.hash === '#report';
    if (wantReport) {
      if (currentView === 'report' && reportData) return;
      if (!generateReport(false)) {
        try { history.replaceState({ view: 'input' }, '', '#input'); } catch (error) { /* noop */ }
        setView('input', { push: false, scroll: false });
      }
    } else if (currentView !== 'input') {
      setView('input', { push: false, scroll: true });
    }
  }

  /* ============================== 生成报告入口 ============================== */
  function generateReport(push) {
    const issue = E.validateProject(state);
    if (issue) {
      showIssue(issue);
      return false;
    }
    const normalized = E.normalizeState(clone(state));
    let M;
    let J;
    let V;
    let checks;
    try {
      M = E.computeModel(normalized);
      J = E.judge(normalized, M);
      V = E.verdictOf(J);
      checks = E.reviewChecks(normalized);
    } catch (error) {
      const msg = error && error.message ? error.message : '参数组合超出可计算范围';
      showToast('无法生成报告：' + msg);
      showIssue({ key: 'i0', message: '无法完成测算：' + msg });
      return false;
    }
    state = normalized;
    reportData = { state: normalized, M, J, V, checks, generatedAt: new Date() };
    persistNow();
    renderReport();
    setView('report', { push: push !== false, scroll: true });
    return true;
  }

  /* ============================== 报告渲染 ============================== */
  const REPORT_TOC = [
    { id: 'sec-overview', label: '评估概览' },
    { id: 'sec-cashflow', label: '现金流分析' },
    { id: 'sec-return', label: '收益与成本' },
    { id: 'sec-debt', label: '融资与偿债' },
    { id: 'sec-sensitivity', label: '敏感性分析' },
    { id: 'sec-statements', label: '财务报表' },
    { id: 'sec-notes', label: '评价依据与复核' },
  ];

  function icon(name, cls) {
    return `<svg class="icon${cls ? ' ' + cls : ''}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
  }

  function finiteVal(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function sumValues(arr) {
    return (arr || []).reduce((acc, v) => acc + (finiteVal(v) ? v : 0), 0);
  }

  function idxMin(arr) {
    let index = 0;
    let value = Infinity;
    (arr || []).forEach((v, i) => {
      if (finiteVal(v) && v < value) { value = v; index = i; }
    });
    return { index, value: finiteVal(value) ? value : NaN };
  }

  function formatReportTime(date) {
    try {
      const d = date instanceof Date ? date : new Date(date);
      if (isNaN(d.getTime())) return '';
      const pad = n => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch (error) { return ''; }
  }

  function textOr(value, fallback) {
    const text = String(value == null ? '' : value).trim();
    return text || fallback || '未填写';
  }

  function verdictTone(V) {
    return V.tone === 'pass' ? 'pass' : V.tone === 'review' ? 'review' : 'fail';
  }

  function statusClass(item) {
    if (!item) return 'status-na';
    if (item.review) return 'status-review';
    if (item.applicable === false || item.pass === null) return 'status-na';
    return item.pass ? 'status-pass' : 'status-fail';
  }

  function statusBadge(item) {
    if (!item) return '';
    return `<span class="status-badge ${statusClass(item)}">${esc(E.judgmentLabel(item))}</span>`;
  }

  function kpiCard(item, options) {
    const opts = options || {};
    const it = item || {};
    const numeric = finiteVal(it.val) && !it.review && it.applicable !== false;
    const main = numeric ? (opts.format ? opts.format(it.val) : E.fmt(it.val, 2)) : (it.disp || '—');
    const unit = numeric && opts.unit ? `<small>${esc(opts.unit)}</small>` : '';
    let note = opts.note || '';
    if (!note) note = it.review ? '尚未设置评价基准' : '评价基准：' + (it.base || '—');
    return `<article class="kpi-card">
      <div class="kpi-head"><span>${esc(opts.label || it.label || '')}</span><span class="kpi-head-icon">${icon(opts.icon || 'report')}</span></div>
      <strong class="kpi-value${numeric ? '' : ' is-text'}">${esc(main)}${unit}</strong>
      <div class="kpi-foot">${statusBadge(it)}<span class="kpi-note">${esc(note)}</span></div>
    </article>`;
  }

  function criterionNote(item) {
    if (!item) return '';
    if (item.review) return '缺少评价基准，建议补充后复核。';
    if (item.applicable === false || item.pass === null) return '本项目未发生相应偿债义务，不参与达标判断。';
    return item.pass ? '达到或优于评价基准。' : '未达到评价基准，需结合敏感性分析进一步判断。';
  }

  function renderCriteria(items) {
    return items.map(item => {
      let cls = '';
      if (item.review) cls = ' is-review';
      else if (item.pass === true) cls = ' is-pass';
      else if (item.pass === false && item.applicable !== false) cls = ' is-fail';
      const disp = item.disp || '—';
      const valueText = item.review || item.applicable === false
        ? disp
        : (item.unit && disp.indexOf(item.unit) === -1 ? disp + ' ' + item.unit : disp);
      return `<article class="criterion${cls}">
        <div class="criterion-top">
          <span class="criterion-label">${esc(item.label)}</span>
          ${statusBadge(item)}
        </div>
        <strong class="criterion-value">${esc(valueText)}</strong>
        <span class="criterion-base">评价基准：${esc(item.base || '—')}</span>
        <p class="criterion-note">${esc(criterionNote(item))}</p>
      </article>`;
    }).join('');
  }

  function sectionHead(no, title, desc, actions) {
    return `<div class="report-section-head">
      <div>
        <span class="report-index">SECTION ${esc(no)}</span>
        <h2>${esc(title)}</h2>
        <p>${esc(desc)}</p>
      </div>
      ${actions ? `<div class="section-actions">${actions}</div>` : ''}
    </div>`;
  }

  function tocHtml() {
    return `<nav class="report-toc" aria-label="报告目录">${REPORT_TOC.map(item =>
      `<button type="button" data-target="${item.id}">${esc(item.label)}</button>`).join('')}</nav>`;
  }

  function statCard(label, value, note, accent) {
    return `<article class="stat-card${accent ? ' is-accent' : ''}"><span>${esc(label)}</span><strong>${esc(value)}</strong><small>${esc(note)}</small></article>`;
  }

  function noteBox(text) {
    return `<div class="chart-note">${icon('info')}<span>${esc(text)}</span></div>`;
  }

  function renderCover(r) {
    const s = r.state;
    const vTone = verdictTone(r.V);
    const sealIcon = r.V.key === 'pass' ? 'check' : r.V.key === 'review' ? 'clock' : 'alert';
    const industry = textOr(s.projIndustry, (RULES.industries.find(row => row.key === s.industryKey) || {}).name || '未填写');
    const period = `${s.buildYears} 年建设 · ${s.opYears} 年运营`;
    return `<header class="report-cover">
      <div class="cover-main">
        <div class="eyebrow light"><span class="eyebrow-line"></span>PROJECT FINANCIAL ASSESSMENT</div>
        <h1>${esc(s.projName)}</h1>
        <p class="cover-sub">财务评估报告 · ${esc(textOr(s.projPlace, '项目所在地未填写'))} · ${esc(industry)}</p>
        <div class="cover-meta">
          <div><span>编制单位</span><strong>${esc(textOr(s.reportOrg))}</strong></div>
          <div><span>报告编号</span><strong>${esc(textOr(s.reportNo))}</strong></div>
          <div><span>编制日期</span><strong>${esc(textOr(s.reportDate))}</strong></div>
          <div><span>计算期</span><strong>${esc(period)}</strong></div>
        </div>
        <div class="cover-tags">
          <span class="tag tag-light">${esc(E.OPTION_LABELS.caliber[s.caliber] || '')}</span>
          <span class="tag tag-light">${esc(industry)}</span>
          <span class="tag tag-light">基准收益率 ${E.pct(s.i0, 2)}</span>
        </div>
      </div>
      <div class="verdict-seal tone-${vTone}">
        <span class="seal-ring">${icon(sealIcon)}</span>
        <span class="seal-label">评估结论</span>
        <strong>${esc(r.V.title)}</strong>
        <small>生成于 ${esc(formatReportTime(r.generatedAt))}</small>
      </div>
    </header>`;
  }

  function renderKpiRow(r) {
    const s = r.state;
    const J = r.J;
    const get = key => J.items.find(item => item.key === key);
    return `<div class="kpi-grid">
      ${kpiCard(get('npvAi'), { label: '全部投资财务净现值', icon: 'coins', unit: '万元', note: `折现率 ${E.pct(s.i0, 2)} · 基准 ≥ 0` })}
      ${kpiCard(get('irrAi'), { label: '全部投资内部收益率', icon: 'trend', format: value => E.pct(value, 2), note: `基准 ≥ ${E.pct(s.i0, 2)}` })}
      ${kpiCard(get('ptAi'), { label: '全部投资静态回收期', icon: 'clock', unit: '年', note: get('ptAi') && get('ptAi').review ? '尚未设置回收期基准' : `评价基准：${get('ptAi') ? get('ptAi').base : '—'}` })}
      ${kpiCard(get('irrEq'), { label: '资本金内部收益率', icon: 'wallet', format: value => E.pct(value, 2), note: `基准 ≥ ${E.pct(s.i0Equity == null ? s.i0 : s.i0Equity, 2)}` })}
    </div>`;
  }

  function renderVerdictBar(r) {
    const items = r.J.items || [];
    const failed = items.filter(item => item.pass === false && !item.review && item.applicable !== false).length;
    const passed = items.filter(item => item.pass === true && !item.review).length;
    const reviews = items.filter(item => item.review).length;
    const na = items.filter(item => item.applicable === false && !item.review).length;
    const decided = passed + failed;
    const rate = decided > 0 ? passed / decided : 0;
    return `<div class="report-verdict-bar">
      <div class="verdict-counts">
        <span><strong>${items.length}</strong>评价指标</span>
        <span class="count-pass"><strong>${passed}</strong>达标</span>
        <span class="count-fail"><strong>${failed}</strong>未达标</span>
        <span><strong>${reviews}</strong>待复核</span>
        ${na ? `<span><strong>${na}</strong>不适用</span>` : ''}
      </div>
      <div class="verdict-meter">
        <span class="verdict-meter-label">达标率 ${E.pct(rate, 0)}</span>
        <span class="verdict-meter-track"><span class="verdict-meter-fill" style="width:${Math.max(0, Math.min(100, rate * 100)).toFixed(1)}%"></span></span>
      </div>
    </div>`;
  }

  function renderOverviewSection(r) {
    const s = r.state;
    const M = r.M;
    const vTone = verdictTone(r.V);
    const boxIcon = r.V.key === 'pass' ? 'check' : r.V.key === 'review' ? 'clock' : 'alert';
    const wcValue = Math.max(0, finiteVal(M.wcY[M.wcY.length - 1]) ? M.wcY[M.wcY.length - 1] : 0);
    const invTotal = finiteVal(M.totalInv) && M.totalInv !== 0 ? M.totalInv : (M.conInv + M.buildIntTotal + wcValue);
    const invRows = [
      { label: '建设投资', value: Math.max(0, finiteVal(M.conInv) ? M.conInv : 0), color: C.COLORS.forest },
      { label: '建设期利息', value: Math.max(0, finiteVal(M.buildIntTotal) ? M.buildIntTotal : 0), color: C.COLORS.gold },
      { label: '流动资金', value: wcValue, color: C.COLORS.clay },
    ];
    const denom = invTotal > 0 ? invTotal : sumValues(invRows.map(row => row.value));
    const stackBar = invRows.map(row => {
      const width = denom > 0 ? row.value / denom * 100 : 0;
      return `<span style="width:${width.toFixed(2)}%;background:${row.color}" title="${esc(row.label)}：${esc(E.fmt(row.value, 2))} 万元（${esc(E.pct(denom > 0 ? row.value / denom : 0, 1))}）"></span>`;
    }).join('');
    const stackLegend = invRows.map(row => `<div class="stack-row">
      <span class="stack-row-label"><i class="stack-row-dot" style="background:${row.color}"></i>${esc(row.label)}</span>
      <span><strong>${esc(E.fmt(row.value, 2))}</strong><small>${esc(E.pct(denom > 0 ? row.value / denom : 0, 1))}</small></span>
    </div>`).join('');
    const wcLoan = wcValue * (s.wcLoanRatio || 0);
    const fundingRows = [
      { label: '项目资本金', value: finiteVal(M.capTotal) ? M.capTotal : 0 },
      { label: '长期借款（含建设期利息）', value: finiteVal(M.ltP0) ? M.ltP0 : 0 },
      { label: '流动资金借款', value: wcLoan },
    ];
    const fundingTotal = sumValues(fundingRows.map(row => row.value));
    return `<section class="report-section" id="sec-overview">
      ${sectionHead('01', '评估概览', '汇总项目评价结论、关键指标与总投资构成，快速判断项目财务可行性。')}
      <div class="verdict-box tone-${vTone}">
        <span class="verdict-box-icon">${icon(boxIcon)}</span>
        <div><h3>${esc(r.V.title)}</h3><p>${esc(r.V.desc)}</p></div>
      </div>
      <div class="criteria-grid">${renderCriteria(r.J.items || [])}</div>
      <div class="report-two-col">
        <div class="panel">
          <h3><span>总投资构成</span><small>合计 ${esc(E.fmt(invTotal, 2))} 万元</small></h3>
          <div class="stack-bar">${stackBar}</div>
          <div class="stack-legend">${stackLegend}</div>
        </div>
        <div class="panel">
          <h3><span>资金筹措结构</span><small>合计 ${esc(E.fmt(fundingTotal, 2))} 万元</small></h3>
          <div class="capital-list">
            ${fundingRows.map(row => `<div class="capital-row"><span>${esc(row.label)}</span><strong>${esc(E.fmt(row.value, 2))}</strong></div>`).join('')}
            <div class="capital-total"><span>资金来源合计</span><strong>${esc(E.fmt(fundingTotal, 2))}</strong></div>
          </div>
          ${noteBox('项目资本金包含建设期资本金与流动资金资本金；长期借款为建设期借款本金与建设期利息之和。')}
        </div>
      </div>
    </section>`;
  }

  function renderCashflowSection(r) {
    const s = r.state;
    const M = r.M;
    const labels = E.timelineLabels(s);
    const minAi = idxMin(M.aiCum);
    const minEq = idxMin(M.eqCum);
    const finalAi = finiteVal(M.aiCum[M.aiCum.length - 1]) ? M.aiCum[M.aiCum.length - 1] : NaN;
    const aiChart = C.cashflow(labels, M.aiCf, M.aiCum, { title: '全部投资净现金流量与累计净现金流（税后）' });
    const eqChart = C.cashflow(labels, M.eqCf, M.eqCum, { title: '资本金净现金流量与累计净现金流（税后）' });
    const aiNote = s.caliber === 'legacy'
      ? '原表对照口径按历史表格处理方式计算：全部投资现金流包含建设期利息，资本金现金流仅扣除长期借款利息。该口径用于复现历史表格，不建议作为正式报批依据。'
      : '全部投资净现金流按融资前口径编制：现行规范口径下不含建设期利息，运营期不扣除利息支出。计算期合计 ' + labels.length + ' 年，评价折现率 ' + E.pct(s.i0, 2) + '。';
    const eqNote = s.caliber === 'legacy'
      ? '原表对照口径下，资本金现金流按历史表格口径扣除长期借款本金及利息，其他利息与流动资金借款处理与现行规范口径存在差异。'
      : '资本金净现金流按融资后口径编制：扣除借款本金偿还、全部利息支出与所得税，并计列流动资金借款的取得与偿还。';
    return `<section class="report-section" id="sec-cashflow">
      ${sectionHead('02', '现金流分析', '从全部投资和资本金两个口径观察净现金流量与累计净现金流，识别回收期与资金平衡状况。')}
      <div class="chart-grid">
        <article class="chart-card full">
          <h3><span>全部投资现金流</span><small>融资前口径 · 单位：万元</small></h3>
          ${aiChart}
          ${noteBox(aiNote)}
        </article>
        <article class="chart-card full">
          <h3><span>资本金现金流</span><small>融资后口径 · 单位：万元</small></h3>
          ${eqChart}
          ${noteBox(eqNote)}
        </article>
      </div>
      <div class="stat-grid">
        ${statCard('累计净现金流最低点（全部投资）', E.fmt(minAi.value, 2), `第 ${minAi.index + 1} 年出现 · 单位：万元`)}
        ${statCard('累计净现金流最低点（资本金）', E.fmt(minEq.value, 2), `第 ${minEq.index + 1} 年出现 · 单位：万元`)}
        ${statCard('计算期末累计净现金流（全部投资）', E.fmt(finalAi, 2), `第 ${labels.length} 年 · 单位：万元`, true)}
      </div>
    </section>`;
  }

  function renderReturnSection(r) {
    const s = r.state;
    const M = r.M;
    const ny = M.normalY;
    const opLabels = Array.from({ length: s.opYears }, (_, i) => `第 ${s.buildYears + i + 1} 年`);
    const normalYear = s.buildYears + ny + 1;
    const chart = C.revenueCost(opLabels, M.revY, M.totCostY, M.netProfitY);
    const costItems = [
      { label: '经营成本', value: finiteVal(M.opcY[ny]) ? M.opcY[ny] : 0, color: C.COLORS.forest },
      { label: '折旧费', value: finiteVal(M.depTotY[ny]) ? M.depTotY[ny] : 0, color: C.COLORS.gold },
      { label: '摊销费', value: finiteVal(M.amortY[ny]) ? M.amortY[ny] : 0, color: C.COLORS.moss },
      { label: '利息支出', value: finiteVal(M.intTotalY[ny]) ? M.intTotalY[ny] : 0, color: C.COLORS.clay },
    ];
    const totalCost = finiteVal(M.totCostY[ny]) ? M.totCostY[ny] : sumValues(costItems.map(item => item.value));
    const donut = C.donut(costItems, '总成本费用', C.compact(totalCost));
    const donutLegend = costItems.map(item => {
      const share = totalCost > 0 ? item.value / totalCost : 0;
      return `<div class="stack-row">
        <span class="stack-row-label"><i class="stack-row-dot" style="background:${item.color}"></i>${esc(item.label)}</span>
        <span><strong>${esc(E.fmt(item.value, 2))}</strong><small>${esc(E.pct(share, 1))}</small></span>
      </div>`;
    }).join('');
    return `<section class="report-section" id="sec-return">
      ${sectionHead('03', '收益与成本', '结合正常年份的收入、成本、利润与盈亏平衡点，判断项目的盈利能力和抗风险空间。')}
      <article class="chart-card full">
        <h3><span>分年营业收入、总成本费用与净利润</span><small>运营期 · 单位：万元</small></h3>
        ${chart}
        ${noteBox('营业收入为' + (s.caliber === 'legacy' ? '含税' : '不含税') + '口径；总成本费用包含经营成本、折旧费、摊销费与利息支出。')}
      </article>
      <div class="stat-grid">
        ${statCard('总投资收益率 ROI（正常年）', E.pct(M.roiPre, 2), `第 ${normalYear} 年 · 息税前利润 / 项目总投资`, true)}
        ${statCard('资本金净利润率 ROE（正常年）', E.pct(M.roeNormal, 2), `第 ${normalYear} 年 · 净利润 / 项目资本金`)}
        ${statCard('盈亏平衡点（生产能力利用率）', E.pct(M.bepNormal, 1), `第 ${normalYear} 年 · 低于该利用率则亏损`)}
      </div>
      <div class="report-two-col">
        <div class="panel">
          <h3><span>正常年总成本费用结构</span><small>第 ${normalYear} 年 · 合计 ${esc(E.fmt(totalCost, 2))} 万元</small></h3>
          <div class="donut-layout">
            <div>${donut}</div>
            <div class="donut-legend">${donutLegend}</div>
          </div>
        </div>
        <div class="panel">
          <h3><span>指标解读</span><small>口径与计算方式</small></h3>
          <div class="check-list">
            <div class="check-item"><span class="check-dot ok"></span><div class="check-item-copy"><div class="check-item-title"><strong>总投资收益率</strong></div><p>正常年份息税前利润与项目总投资的比率，反映全部投资的获利能力。</p></div></div>
            <div class="check-item"><span class="check-dot ok"></span><div class="check-item-copy"><div class="check-item-title"><strong>资本金净利润率</strong></div><p>正常年份净利润与项目资本金的比率，反映投资者权益资金的收益水平。</p></div></div>
            <div class="check-item"><span class="check-dot"></span><div class="check-item-copy"><div class="check-item-title"><strong>盈亏平衡点</strong></div><p>以生产能力利用率表示，达到该利用率时项目处于盈亏平衡状态，可作为经营安全边际的参考。</p></div></div>
          </div>
        </div>
      </div>
    </section>`;
  }

  function renderDebtSection(r) {
    const s = r.state;
    const M = r.M;
    const J = r.J;
    const opLabels = Array.from({ length: s.opYears }, (_, i) => `第 ${s.buildYears + i + 1} 年`);
    const icr = (J.items || []).find(item => item.key === 'icr');
    const dscr = (J.items || []).find(item => item.key === 'dscr');
    const hasDebt = (finiteVal(M.ltP0) && M.ltP0 > 0) || (M.debtServiceY || []).some(v => v > 0);
    const wcValue = Math.max(0, finiteVal(M.wcY[M.wcY.length - 1]) ? M.wcY[M.wcY.length - 1] : 0);
    const wcLoan = wcValue * (s.wcLoanRatio || 0);
    const minCum = idxMin(M.cumSurplusY);
    const debtChart = hasDebt
      ? `<article class="chart-card full">
          <h3><span>运营期借款还本付息</span><small>单位：万元</small></h3>
          ${C.debtService(opLabels, M.debtPrincipalY, M.intTotalY, { title: '运营期借款还本付息' })}
          ${noteBox('借款偿还期内各年应还本金与利息按选定还款方式测算；最低利息备付率和偿债备付率用于衡量偿债能力。')}
        </article>`
      : `<div class="panel">
          <h3><span>借款还本付息</span><small>本项目未安排长期借款</small></h3>
          <p class="muted">当前参数下项目未使用长期借款，运营期无长期借款还本付息现金流；利息备付率与偿债备付率不适用。</p>
        </div>`;
    const fundingChart = C.funding(opLabels, M.srcY, M.useY, M.cumSurplusY);
    const minCumText = finiteVal(minCum.value)
      ? `运营期累计盈余资金最低为 ${E.fmt(minCum.value, 2)} 万元，出现在第 ${s.buildYears + minCum.index + 1} 年；${minCum.value >= 0 ? '各年累计盈余资金均不低于 0，项目具备财务生存能力。' : '累计盈余资金为负，存在资金缺口，需补充融资或调整运营安排。'}`
      : '累计盈余资金数据不完整。';
    return `<section class="report-section" id="sec-debt">
      ${sectionHead('04', '融资与偿债', '分析资金来源与运用、借款还本付息安排以及项目财务生存能力。')}
      <div class="stat-grid">
        ${statCard('最低利息备付率 ICR', icr ? icr.disp : '—', icr && icr.applicable === false ? '无相应付息债务' : '评价基准：≥ 1', true)}
        ${statCard('最低偿债备付率 DSCR', dscr ? dscr.disp : '—', dscr && dscr.applicable === false ? '无相应还本付息义务' : '评价基准：≥ 1')}
        ${statCard('长期借款（含建设期利息）', E.fmt(M.ltP0, 2), '建设期借款本金与建设期利息合计 · 万元')}
        ${statCard('流动资金借款（期末）', E.fmt(wcLoan, 2), `按流动资金 ${esc(E.pct(s.wcLoanRatio || 0, 0))} 测算 · 万元`)}
      </div>
      <div class="chart-grid" style="margin-top:13px">
        ${debtChart}
        <article class="chart-card full">
          <h3><span>资金来源、运用与累计盈余</span><small>运营期 · 单位：万元</small></h3>
          ${fundingChart}
          ${noteBox(minCumText)}
        </article>
      </div>
    </section>`;
  }

  function criticalPoint(ks, values) {
    for (let i = 0; i < values.length - 1; i++) {
      const v1 = values[i];
      const v2 = values[i + 1];
      if (!finiteVal(v1) || !finiteVal(v2)) continue;
      if (v1 === 0) return ks[i];
      if ((v1 > 0 && v2 < 0) || (v1 < 0 && v2 > 0)) {
        return ks[i] + (ks[i + 1] - ks[i]) * (0 - v1) / (v2 - v1);
      }
    }
    const last = values[values.length - 1];
    return last === 0 ? ks[ks.length - 1] : null;
  }

  function shiftText(k) {
    if (!finiteVal(k)) return '区间内未出现';
    const shift = (k - 1) * 100;
    return (shift >= 0 ? '+' : '') + shift.toFixed(1) + '%';
  }

  function reportCell(cell, index) {
    if (cell == null || cell === '') return '<td>—</td>';
    if (finiteVal(cell)) {
      const cls = index > 0 && cell < 0 ? ' class="num-neg"' : '';
      return `<td${cls}>${esc(E.fmt(cell, 2))}</td>`;
    }
    return `<td>${esc(String(cell))}</td>`;
  }

  function reportTableHtml(table) {
    const head = `<tr>${table.headers.map(text => `<th>${esc(text)}</th>`).join('')}</tr>`;
    const body = table.rows.map(row => `<tr>${row.map((cell, index) => reportCell(cell, index)).join('')}</tr>`).join('');
    const foot = table.totalRow
      ? `<tfoot><tr>${table.totalRow.map((cell, index) => reportCell(cell, index)).join('')}</tr></tfoot>`
      : '';
    return `<div class="report-table-wrap"><table class="report-table"><thead>${head}</thead><tbody>${body}</tbody>${foot}</table></div>${table.caption ? `<p class="table-caption">${esc(table.caption)}</p>` : ''}`;
  }

  function makeTable(headers, rows, caption, totalRow) {
    return { headers, rows, caption: caption || '', totalRow: totalRow || null };
  }

  function buildReportTables(r) {
    const s = r.state;
    const M = r.M;
    const buildLabels = Array.from({ length: s.buildYears }, (_, i) => `第 ${i + 1} 年`);
    const opLabels = Array.from({ length: s.opYears }, (_, i) => `第 ${s.buildYears + i + 1} 年`);
    const rowSum = arr => sumValues(arr);
    const share = value => M.conInv > 0 ? E.pct(value / M.conInv, 1) : '—';
    const buildTable = makeTable(
      ['项目', '金额（万元）', '占建设投资比例'],
      [
        ['建筑工程费', M.gBuild, share(M.gBuild)],
        ['设备购置费', M.gEquip, share(M.gEquip)],
        ['安装工程费', M.gInst, share(M.gInst)],
        ['工程建设其他费用', M.gOther, share(M.gOther)],
        ['基本预备费', M.rsvBasic, share(M.rsvBasic)],
        ['涨价预备费', M.rsvPrice, share(M.rsvPrice)],
      ],
      '单位：万元。占比按建设投资合计计算，尾差由四舍五入造成。',
      ['建设投资合计', M.conInv, M.conInv > 0 ? '100.0%' : '—']
    );
    const fundingTable = makeTable(
      ['项目', ...buildLabels, '合计'],
      [
        ['建设投资', ...M.invY, rowSum(M.invY)],
        ['建设期利息', ...M.intBuild, rowSum(M.intBuild)],
        ['资金来源合计', ...M.fundTotalY, rowSum(M.fundTotalY)],
        ['项目资本金', ...M.capBuildY, rowSum(M.capBuildY)],
        ['长期借款', ...M.loanY, rowSum(M.loanY)],
      ],
      '单位：万元。长期借款为建设期各年借款本金；建设期利息资本化后计入长期借款余额。'
    );
    const wcTable = makeTable(
      ['项目', ...opLabels, '合计'],
      [
        ['流动资产', ...M.caY, rowSum(M.caY)],
        ['流动负债', ...M.apY, rowSum(M.apY)],
        ['流动资金占用', ...M.wcY, rowSum(M.wcY)],
        ['流动资金增加额', ...M.wcIncY, rowSum(M.wcIncY)],
      ],
      '单位：万元。运营期第一年流动资金的增加额计入项目总投资。'
    );
    const costTable = makeTable(
      ['项目', ...opLabels, '合计'],
      [
        ['外购原材料费', ...M.matY, rowSum(M.matY)],
        ['外购燃料及动力费', ...M.fuelY, rowSum(M.fuelY)],
        ['工资及福利费', ...M.wagY, rowSum(M.wagY)],
        ['修理费', ...M.repY, rowSum(M.repY)],
        ['其他费用', ...M.othY, rowSum(M.othY)],
        ['经营成本', ...M.opcY, rowSum(M.opcY)],
        ['折旧费', ...M.depTotY, rowSum(M.depTotY)],
        ['摊销费', ...M.amortY, rowSum(M.amortY)],
        ['利息支出', ...M.intTotalY, rowSum(M.intTotalY)],
        ['总成本费用', ...M.totCostY, rowSum(M.totCostY)],
      ],
      '单位：万元。总成本费用 = 经营成本 + 折旧费 + 摊销费 + 利息支出。'
    );
    const taxTable = makeTable(
      ['项目', ...opLabels, '合计'],
      [
        ['营业收入', ...M.revY, rowSum(M.revY)],
        ['销项税额', ...M.outputVatY, rowSum(M.outputVatY)],
        ['进项税额', ...M.inputVatY, rowSum(M.inputVatY)],
        ['应纳增值税', ...M.vatY, rowSum(M.vatY)],
        ['城市维护建设税', ...M.cityY, rowSum(M.cityY)],
        ['教育费附加及地方教育附加', ...M.eduY, rowSum(M.eduY)],
        ['营业税金及附加', ...M.taxSurY, rowSum(M.taxSurY)],
      ],
      '单位：万元。' + (s.caliber === 'legacy' ? '原表对照口径下营业收入为含税口径。' : '现行规范口径下营业收入为不含税口径。')
    );
    const profitTable = makeTable(
      ['项目', ...opLabels, '合计'],
      [
        ['营业收入', ...M.revY, rowSum(M.revY)],
        ['总成本费用', ...M.totCostY, rowSum(M.totCostY)],
        ['营业税金及附加', ...M.taxSurY, rowSum(M.taxSurY)],
        ['利润总额', ...M.profitY, rowSum(M.profitY)],
        ['所得税费用', ...M.incTaxY, rowSum(M.incTaxY)],
        ['净利润', ...M.netProfitY, rowSum(M.netProfitY)],
        ['盈余公积', ...M.surplusY, rowSum(M.surplusY)],
        ['公益金', ...M.welfareY, rowSum(M.welfareY)],
        ['未分配利润', ...M.undistY, rowSum(M.undistY)],
        ['累计未分配利润', ...M.cumUndistY, rowSum(M.cumUndistY)],
      ],
      '单位：万元。盈余公积、公益金按净利润和相应计提比例计算。'
    );
    const planTable = makeTable(
      ['项目', ...opLabels, '合计'],
      [
        ['资金来源', ...M.srcY, rowSum(M.srcY)],
        ['资金运用', ...M.useY, rowSum(M.useY)],
        ['净现金流量', ...M.surplusY2, rowSum(M.surplusY2)],
        ['累计盈余资金', ...M.cumSurplusY, rowSum(M.cumSurplusY)],
      ],
      '单位：万元。本表为财务计划现金流量表摘要，累计盈余资金反映各年资金平衡结果。'
    );
    const bsRows = [
      ['资产总额', ...M.bs.map(item => item.asset)],
      ['流动资产', ...M.bs.map(item => item.ca)],
      ['固定资产净值', ...M.bs.map(item => item.faNet)],
      ['无形资产净值', ...M.bs.map(item => item.iaNet)],
      ['负债总额', ...M.bs.map(item => item.cl + item.ltBal)],
      ['流动负债', ...M.bs.map(item => item.cl)],
      ['长期借款', ...M.bs.map(item => item.ltBal)],
      ['所有者权益', ...M.bs.map(item => item.equity)],
      ['负债及所有者权益合计', ...M.bs.map(item => item.liabEq)],
    ].map(row => [...row, rowSum(row.slice(1))]);
    const bsTable = makeTable(['项目', ...opLabels, '合计'], bsRows, '单位：万元。资产负债表按运营期各年末余额列示。');
    return [
      { no: '01', title: '建设投资估算表', sheet: '建设投资估算', table: buildTable },
      { no: '02', title: '建设期利息与资金筹措表', sheet: '资金筹措与利息', table: fundingTable },
      { no: '03', title: '流动资金估算表', sheet: '流动资金估算', table: wcTable },
      { no: '04', title: '总成本费用估算表', sheet: '总成本费用', table: costTable },
      { no: '05', title: '营业收入、税金及增值税估算表', sheet: '收入税金与增值税', table: taxTable },
      { no: '06', title: '利润与利润分配表', sheet: '利润与利润分配', table: profitTable },
      { no: '07', title: '财务计划现金流量表（摘要）', sheet: '财务计划现金流量', table: planTable },
      { no: '08', title: '资产负债表', sheet: '资产负债表', table: bsTable },
    ];
  }

  function buildStatements(r) {
    return buildReportTables(r).map((statement, index) => Object.assign({}, statement, { open: index === 0 }));
  }

  function renderSensitivitySection(r) {
    const s = r.state;
    const M = r.M;
    const ks = M.sens.ks;
    const labels = ks.map(k => Math.round(k * 100) + '%');
    const series = [
      { name: '建设投资', values: M.sens.inv, color: C.COLORS.forest },
      { name: '经营成本', values: M.sens.opc, color: C.COLORS.gold },
      { name: '营业收入', values: M.sens.rev, color: C.COLORS.clay },
    ];
    const chart = C.sensitivity(labels, series);
    const table = makeTable(
      ['变动幅度', '建设投资变动', '经营成本变动', '营业收入变动'],
      ks.map((k, i) => [`${Math.round(k * 100)}%`, M.sens.inv[i], M.sens.opc[i], M.sens.rev[i]]),
      '单位：万元。数值为单因素变动后的全部投资财务净现值（NPV）。'
    );
    const risk = [
      { label: '建设投资', values: M.sens.inv },
      { label: '经营成本', values: M.sens.opc },
      { label: '营业收入', values: M.sens.rev },
    ].map(item => `<div class="risk-card"><span>${esc(item.label)} · 临界变动</span><strong>${esc(shiftText(criticalPoint(ks, item.values)))}</strong><small>使全部投资 NPV 归零的临界变动幅度（以基准为 100%）</small></div>`).join('');
    return `<section class="report-section" id="sec-sensitivity">
      ${sectionHead('05', '敏感性分析', '考察建设投资、经营成本和营业收入在 ±20% 区间内单独变动时，对全部投资财务净现值的影响。')}
      <article class="chart-card full">
        <h3><span>单因素敏感性分析</span><small>观察指标：全部投资财务净现值（税后）</small></h3>
        ${chart}
        ${noteBox('每次仅调整一个因素，其余参数保持不变；临界变动为在该区间内使全部投资 NPV 归零的变动幅度。')}
      </article>
      <div class="risk-cards">${risk}</div>
      <div style="margin-top:13px">${reportTableHtml(table)}</div>
    </section>`;
  }

  function renderStatementsSection(r) {
    const statements = buildStatements(r);
    const action = `<button class="btn btn-ghost btn-sm" type="button" data-report-action="toggle-statements">${icon('chevron-down')}<span>展开全部</span></button>`;
    const list = statements.map(statement => `<details class="statement"${statement.open ? ' open' : ''}>
      <summary><span class="statement-no">${esc(statement.no)}</span><span>${esc(statement.title)}</span><small>单位：万元</small></summary>
      <div class="statement-body">${reportTableHtml(statement.table)}</div>
    </details>`).join('');
    return `<section class="report-section" id="sec-statements">
      ${sectionHead('06', '财务报表', '以下报表依据本次参数和模型口径自动生成，金额单位为万元，保留两位小数。', action)}
      <div class="statement-toolbar"><span>共 ${statements.length} 张报表 · 点击表名展开或收起</span><span>金额单位：万元</span></div>
      <div class="statement-list">${list}</div>
    </section>`;
  }

  function renderNotesSection(r) {
    const basis = RULES.basisDocs.map(doc => `<div class="basis-card"><strong>${esc(doc.name)}</strong><span>${esc(doc.no)}</span><p>${esc(doc.scope)}</p></div>`).join('');
    const checks = (r.checks || []).map(check => `<div class="check-item">
      <span class="check-dot ${esc(check.status || '')}"></span>
      <div class="check-item-copy">
        <div class="check-item-title"><strong>${esc(check.label)}</strong><span>${esc(check.value)}</span><em>${esc(check.group)}</em></div>
        <p>${esc(check.note || '')}</p>
      </div>
    </div>`).join('');
    return `<section class="report-section" id="sec-notes">
      ${sectionHead('07', '评价依据与复核提示', '列出本次测算采用的方法依据、参数口径以及生成报告前需要人工复核的风险点。')}
      <div class="basis-grid">${basis}</div>
      <div class="panel">
        <h3><span>参数复核提示</span><small>共 ${(r.checks || []).length} 项</small></h3>
        <div class="check-list">${checks || '<p class="muted">无额外复核提示。</p>'}</div>
      </div>
      <div class="disclaimer"><strong>免责声明：</strong>${esc(RULES.disclaimer)}</div>
    </section>`;
  }

  function renderReport() {
    const root = $('reportRoot');
    if (!root) return;
    if (!reportData) {
      root.innerHTML = `<div class="report-empty"><h2>尚未生成报告</h2><p>请先填写并校验项目参数，再生成财务评估报告。</p><button class="btn btn-primary" type="button" data-report-action="back-input">返回参数录入 ${icon('arrow-right')}</button></div>`;
      return;
    }
    const r = reportData;
    root.innerHTML = `<div class="report-root">
      ${renderCover(r)}
      ${renderKpiRow(r)}
      ${renderVerdictBar(r)}
      ${tocHtml()}
      ${renderOverviewSection(r)}
      ${renderCashflowSection(r)}
      ${renderReturnSection(r)}
      ${renderDebtSection(r)}
      ${renderSensitivitySection(r)}
      ${renderStatementsSection(r)}
      ${renderNotesSection(r)}
      <div class="report-end"><strong>衡策 · 项目财务评估</strong><span>本报告由参数化模型自动生成 · ${esc(formatReportTime(r.generatedAt))} · 仅供教学与讨论使用</span></div>
    </div>`;
    if (currentView === 'report') requestAnimationFrame(updateTocActive);
  }

  /* ============================== 报告导出 ============================== */
  function safeFileName(value, fallback) {
    const text = String(value == null ? '' : value)
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[. ]+$/g, '');
    return (text || fallback || '项目').slice(0, 60);
  }

  function downloadBlob(filename, blob) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function loadVendor(globalName, src) {
    return new Promise((resolve, reject) => {
      if (window[globalName]) { resolve(window[globalName]); return; }
      const existing = document.querySelector(`script[data-vendor="${src}"]`);
      const finish = () => {
        if (window[globalName]) resolve(window[globalName]);
        else reject(new Error('导出组件未正确加载'));
      };
      if (existing) {
        if (existing.dataset.loaded === '1') finish();
        else {
          existing.addEventListener('load', finish, { once: true });
          existing.addEventListener('error', () => reject(new Error('导出组件加载失败')), { once: true });
        }
        return;
      }
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.dataset.vendor = src;
      script.addEventListener('load', () => { script.dataset.loaded = '1'; finish(); }, { once: true });
      script.addEventListener('error', () => reject(new Error('导出组件加载失败，请检查网络后重试')), { once: true });
      document.head.appendChild(script);
    });
  }

  function reportValueText(item) {
    if (!item) return '—';
    if (item.review || item.applicable === false) return item.disp || '—';
    if (item.key === 'irrAi' || item.key === 'irrEq') return E.pct(item.val, 2);
    if (item.unit === '万元') return E.fmt(item.val, 2) + ' 万元';
    if (item.unit === '年') return E.fmt(item.val, 2) + ' 年';
    return item.disp || (finiteVal(item.val) ? E.fmt(item.val, 2) : '—');
  }

  async function buildDocxBlob(r, D) {
    const {
      Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell,
      WidthType, AlignmentType, BorderStyle, ShadingType, VerticalAlign,
      TableLayoutType, PageOrientation, HeadingLevel,
    } = D;
    const FONT = 'Microsoft YaHei';
    const COLOR = { ink: '1C2A23', muted: '6A7168', forest: '173A2E', clay: 'B65F3F', line: 'D8D1BF' };
    const s = r.state;
    const M = r.M;
    const J = r.J;

    const run = (value, opts) => {
      opts = opts || {};
      return new TextRun({
        text: String(value == null ? '' : value), font: FONT, size: opts.size || 19,
        bold: !!opts.bold, italics: !!opts.italics, color: opts.color || COLOR.ink,
      });
    };
    const para = (value, opts) => {
      opts = opts || {};
      return new Paragraph({
        alignment: opts.align || AlignmentType.LEFT,
        spacing: { before: opts.before || 0, after: opts.after == null ? 100 : opts.after, line: 300 },
        children: Array.isArray(value) ? value : [run(value, opts)],
      });
    };
    const heading = (title, no) => new Paragraph({
      heading: HeadingLevel.HEADING_1,
      spacing: { before: 320, after: 140 },
      children: [run(`${no ? no + '  ' : ''}${title}`, { size: 29, bold: true, color: COLOR.forest })],
    });

    const border = { style: BorderStyle.SINGLE, size: 4, color: COLOR.line };
    const cell = (value, opts) => {
      opts = opts || {};
      return new TableCell({
        shading: opts.header
          ? { type: ShadingType.CLEAR, color: 'auto', fill: 'E7EEE7' }
          : (opts.total ? { type: ShadingType.CLEAR, color: 'auto', fill: 'EFE8D8' } : undefined),
        verticalAlign: VerticalAlign.CENTER,
        margins: { top: 45, bottom: 45, left: 65, right: 65 },
        children: [new Paragraph({
          alignment: opts.align || AlignmentType.LEFT,
          spacing: { before: 0, after: 0, line: 220 },
          children: [run(value, { size: opts.size || 14, bold: opts.bold || opts.header })],
        })],
      });
    };
    const docTable = (headers, rows, opts) => {
      opts = opts || {};
      const size = opts.size || 14;
      const headRow = new TableRow({
        tableHeader: true,
        children: headers.map((h, i) => cell(h, { header: true, size, bold: true, align: i === 0 ? AlignmentType.LEFT : AlignmentType.CENTER })),
      });
      const bodyRows = rows.map(row => new TableRow({
        children: row.map((value, i) => cell(value, {
          size, align: i === 0 ? AlignmentType.LEFT : AlignmentType.RIGHT,
        })),
      }));
      return new Table({
        rows: [headRow, ...bodyRows],
        width: { size: 100, type: WidthType.PERCENTAGE },
        layout: TableLayoutType.AUTOFIT,
        borders: { top: border, bottom: border, left: border, right: border, insideHorizontal: border, insideVertical: border },
      });
    };

    const valueOf = v => {
      if (v == null) return '—';
      if (finiteVal(v)) return E.fmt(v, 2);
      return String(v);
    };
    const children = [];
    const add = function () {
      for (const node of arguments) children.push(node);
    };

    /* ---------- 封面与结论 ---------- */
    add(para('衡策 · 项目财务评估', { size: 16, bold: true, color: COLOR.clay, after: 60 }));
    add(para(s.projName, { size: 42, bold: true, color: COLOR.forest, after: 100 }));
    const industry = textOr(s.projIndustry, (RULES.industries.find(row => row.key === s.industryKey) || {}).name || '未填写');
    add(para(`财务评估报告 · ${textOr(s.projPlace, '项目所在地未填写')} · ${industry}`, { size: 20, color: COLOR.muted, after: 160 }));
    add(para(`编制单位：${textOr(s.reportOrg)}　报告编号：${textOr(s.reportNo)}　编制日期：${textOr(s.reportDate)}`, { size: 17, after: 50 }));
    add(para(`计算期：${s.buildYears} 年建设 · ${s.opYears} 年运营　计算口径：${OPT.caliber[s.caliber] || '—'}`, { size: 17, after: 170 }));
    add(heading('评估结论', '一'));
    add(new Paragraph({
      spacing: { before: 60, after: 130 },
      shading: { type: ShadingType.CLEAR, color: 'auto', fill: r.V.key === 'pass' ? 'E7F0E7' : r.V.key === 'review' ? 'F4EEDC' : 'F3E4DD' },
      children: [run(r.V.title, { size: 25, bold: true, color: r.V.key === 'pass' ? COLOR.forest : COLOR.clay })],
    }));
    add(para(r.V.desc, { size: 18 }));

    const kpiKeys = ['npvAi', 'irrAi', 'ptAi', 'irrEq'];
    const kpiRows = kpiKeys.map(key => {
      const item = J.items.find(row => row.key === key);
      return [item ? item.label : key, reportValueText(item), item ? (item.base || '—') : '—', item ? E.judgmentLabel(item) : '—'];
    });
    add(docTable(['指标', '结果', '评价基准', '判断'], kpiRows, { size: 16 }));
    add(para('提示：以上结果基于当前录入参数和模型口径自动测算；正式使用前请结合尽职调查和专业判断复核。', { size: 15, color: COLOR.muted, before: 90 }));

    /* ---------- 评价指标与摘要 ---------- */
    add(heading('评价指标与财务摘要', '二'));
    add(docTable(
      ['评价指标', '测算结果', '评价基准', '判断'],
      J.items.map(item => [item.label, reportValueText(item), item.base || '—', E.judgmentLabel(item)]),
      { size: 13 }
    ));

    const ny = M.normalY;
    const normalYear = s.buildYears + ny + 1;
    const minAi = idxMin(M.aiCum);
    const minEq = idxMin(M.eqCum);
    add(para(`正常年为第 ${normalYear} 年：营业收入 ${E.fmt(M.revY[ny], 2)} 万元，总成本费用 ${E.fmt(M.totCostY[ny], 2)} 万元，净利润 ${E.fmt(M.netProfitY[ny], 2)} 万元。`, { before: 140 }));
    add(para(`总投资收益率 ROI ${E.pct(M.roiPre, 2)}，资本金净利润率 ROE ${E.pct(M.roeNormal, 2)}，盈亏平衡点（生产能力利用率）${E.pct(M.bepNormal, 1)}。`));
    add(para(`全部投资累计净现金流最低点为 ${E.fmt(minAi.value, 2)} 万元（第 ${minAi.index + 1} 年）；资本金累计净现金流最低点为 ${E.fmt(minEq.value, 2)} 万元（第 ${minEq.index + 1} 年）。`));
    add(para(`敏感性临界变动：建设投资 ${shiftText(criticalPoint(M.sens.ks, M.sens.inv))}，经营成本 ${shiftText(criticalPoint(M.sens.ks, M.sens.opc))}，营业收入 ${shiftText(criticalPoint(M.sens.ks, M.sens.rev))}。`));

    /* ---------- 敏感性 ---------- */
    add(heading('敏感性分析', '三'));
    add(para('以下为单因素变动后全部投资财务净现值（NPV，单位：万元）。每次仅调整一个因素，其余参数保持不变。', { size: 16, color: COLOR.muted }));
    add(docTable(
      ['变动幅度', '建设投资变动', '经营成本变动', '营业收入变动'],
      M.sens.ks.map((k, i) => [`${Math.round(k * 100)}%`, E.fmt(M.sens.inv[i], 2), E.fmt(M.sens.opc[i], 2), E.fmt(M.sens.rev[i], 2)]),
      { size: 14 }
    ));

    /* ---------- 财务报表 ---------- */
    add(heading('财务报表', '四'));
    buildReportTables(r).forEach(statement => {
      const table = statement.table;
      add(para(`${statement.no}  ${statement.title}`, { size: 20, bold: true, color: COLOR.forest, before: 180, after: 50 }));
      if (table.caption) add(para(table.caption, { size: 13, color: COLOR.muted }));
      const rows = table.rows.map(row => row.map(valueOf));
      if (table.totalRow) rows.push(table.totalRow.map(valueOf));
      add(docTable(table.headers, rows, { size: 12 }));
    });

    /* ---------- 复核提示 ---------- */
    add(heading('评价依据与复核提示', '五'));
    (r.checks || []).forEach(check => {
      add(para(`• ${check.group}｜${check.label}：${check.value}。${check.note || ''}`, { size: 15, after: 50 }));
    });
    add(para(RULES.disclaimer, { size: 14, color: COLOR.muted, italics: true, before: 110 }));
    add(para(`本报告由衡策 · 项目财务评估参数化模型生成于 ${formatReportTime(r.generatedAt)}，仅供教学与讨论使用。`, { size: 14, color: COLOR.muted }));

    const doc = new Document({
      sections: [{
        properties: {
          page: {
            size: { width: 16838, height: 11906, orientation: PageOrientation.LANDSCAPE },
            margin: { top: 720, bottom: 720, left: 620, right: 620 },
          },
        },
        children,
      }],
    });
    /* 使用 base64 中转而不是 Packer.toBlob：避免少数内嵌浏览器在 Blob 打包环节卡住。 */
    const base64 = await Packer.toBase64String(doc);
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  }

  function buildXlsxBlob(r, XLSX) {
    const s = r.state;
    const M = r.M;
    const J = r.J;
    const valueOf = v => {
      if (v == null) return '—';
      if (finiteVal(v)) return E.fmt(v, 2);
      return String(v);
    };
    const wb = XLSX.utils.book_new();
    const addSheet = (name, rows, widths) => {
      const ws = XLSX.utils.aoa_to_sheet(rows);
      if (widths) ws['!cols'] = widths.map(w => ({ wch: w }));
      XLSX.utils.book_append_sheet(wb, ws, name.slice(0, 31));
    };
    const percentKeys = new Set([
      'instRate', 'freightRate', 'basicRsv', 'priceRsv', 'salvageRate', 'assetRecoveryRatio',
      'repairRate', 'otherRate', 'vatRate', 'cityTax', 'eduTax', 'wcLoanRate', 'wcLoanRatio',
      'incomeTax', 'surplusR', 'welfareR', 'ltRate', 'i0', 'i0Pre', 'i0Equity',
    ]);

    const overview = [
      ['衡策 · 项目财务评估报告'],
      ['项目名称', s.projName],
      ['建设地点', s.projPlace],
      ['行业', textOr(s.projIndustry, (RULES.industries.find(row => row.key === s.industryKey) || {}).name || '')],
      ['编制单位', s.reportOrg],
      ['报告编号', s.reportNo],
      ['编制日期', s.reportDate],
      ['建设期（年）', s.buildYears],
      ['运营期（年）', s.opYears],
      ['评估结论', r.V.title],
      ['结论说明', r.V.desc],
      ['生成时间', formatReportTime(r.generatedAt)],
      [],
      ['指标', '结果', '评价基准', '判断'],
      ...J.items.map(item => [item.label, reportValueText(item), item.base || '—', E.judgmentLabel(item)]),
    ];
    addSheet('概览与结论', overview, [24, 30, 24, 16]);

    const cashRows = [
      ['年份', '全部投资净现金流', '全部投资累计净现金流', '资本金净现金流', '资本金累计净现金流'],
    ];
    const labels = E.timelineLabels(s);
    labels.forEach((label, i) => {
      cashRows.push([Number(label), safeNum(M.aiCf[i]), safeNum(M.aiCum[i]), safeNum(M.eqCf[i]), safeNum(M.eqCum[i])]);
    });
    addSheet('现金流量', cashRows, [10, 18, 22, 18, 22]);

    const incomeRows = [['运营年份', '营业收入', '总成本费用', '净利润']];
    for (let i = 0; i < s.opYears; i++) incomeRows.push([i + 1, safeNum(M.revY[i]), safeNum(M.totCostY[i]), safeNum(M.netProfitY[i])]);
    addSheet('收入成本利润', incomeRows, [12, 16, 16, 16]);

    const sensRows = [
      ['变动幅度', '建设投资变动 NPV', '经营成本变动 NPV', '营业收入变动 NPV'],
      ...M.sens.ks.map((k, i) => [`${Math.round(k * 100)}%`, safeNum(M.sens.inv[i]), safeNum(M.sens.opc[i]), safeNum(M.sens.rev[i])]),
      [],
      ['临界变动（NPV 归零）', '建设投资', '经营成本', '营业收入'],
      ['相对基准变动', shiftText(criticalPoint(M.sens.ks, M.sens.inv)), shiftText(criticalPoint(M.sens.ks, M.sens.opc)), shiftText(criticalPoint(M.sens.ks, M.sens.rev))],
    ];
    addSheet('敏感性分析', sensRows, [22, 22, 22, 22]);

    const location = RULES.locationCategories.find(row => row.key === s.location);
    const industryRow = RULES.industries.find(row => row.key === s.industryKey);
    const paramRows = [
      ['参数', '取值', '说明'],
      ['项目名称', s.projName, ''],
      ['建设地点', s.projPlace, ''],
      ['项目行业', s.projIndustry, ''],
      ['纳税人所在地', location ? location.name : s.location, ''],
      ['所属行业', industryRow ? industryRow.name : s.industryKey, ''],
      ['编制单位', s.reportOrg, ''],
      ['报告编号', s.reportNo, ''],
      ['编制日期', s.reportDate, ''],
      ['建设期', s.buildYears, '年'],
      ['运营期', s.opYears, '年'],
      ['生产负荷', s.load.map(v => E.pct(v, 1)).join('、'), '运营期各年，按设计产能的百分比'],
      ['建设投资分年比例', s.invSplit.map(v => E.pct(v, 1)).join('、'), '建设期各年'],
      ['借款比例', s.loanRatio.map(v => E.pct(v, 1)).join('、'), '建设期各年'],
      ['还款方式', OPT.repayMethod[s.repayMethod] || s.repayMethod, ''],
      ['建设期利息计息方式', OPT.buildIntMode[s.buildIntMode] || s.buildIntMode, ''],
      ['增值税计税方法', OPT.vatMethod[s.vatMethod] || s.vatMethod, ''],
      ['评价口径', OPT.caliber[s.caliber] || s.caliber, ''],
      ['现金流时点', OPT.cashFlowTiming[s.cashFlowTiming] || s.cashFlowTiming, ''],
      ['所得税亏损处理', OPT.taxLossMode[s.taxLossMode] || s.taxLossMode, ''],
      ['分年特别所得税率', (s.incomeTaxRates || []).some(v => v != null) ? s.incomeTaxRates.map(v => v == null ? '沿用统一税率' : E.pct(v, 2)).join('、') : '沿用统一税率', '运营期各年'],
    ];
    Object.keys(E.LABELS).forEach(key => {
      const value = s[key];
      if (value == null) return;
      if (percentKeys.has(key)) paramRows.push([E.LABELS[key], E.pct(value, 2), '']);
      else if (['designQty', 'staff', 'depYears', 'landDepYears', 'patentAmortYears', 'startupAmortYears'].includes(key)) paramRows.push([E.LABELS[key], value, '']);
      else if (key === 'ptBase' || key === 'pdBase') paramRows.push([E.LABELS[key], value == null ? '未设置' : value + ' 年', '']);
      else paramRows.push([E.LABELS[key], E.fmt(value, 2), '']);
    });
    ['i0', 'i0Pre', 'i0Equity'].forEach(key => {
      const value = s[key];
      paramRows.push([key === 'i0' ? '全部投资评价折现率' : key === 'i0Pre' ? '融资前评价折现率' : '资本金评价折现率', value == null ? '沿用全部投资折现率' : E.pct(value, 2), '']);
    });
    addSheet('参数明细', paramRows, [22, 36, 28]);

    const engRows = [['序号', '工程或费用名称', '工程量', '单价（元/单位）', '设备购置费（万元）']];
    (s.engItems || []).forEach((item, i) => engRows.push([i + 1, item.name, item.qty, item.price, item.equip]));
    addSheet('工程明细', engRows, [8, 24, 14, 18, 20]);

    buildReportTables(r).forEach(statement => {
      const table = statement.table;
      const rows = [[`${statement.no} ${statement.title}`], [table.caption || '单位：万元'], table.headers];
      table.rows.forEach(row => rows.push(row.map(valueOf)));
      if (table.totalRow) rows.push(table.totalRow.map(valueOf));
      addSheet(statement.sheet, rows, [22, ...Array(Math.max(0, table.headers.length - 2)).fill(13), 15]);
    });

    return new Blob([XLSX.write(wb, { bookType: 'xlsx', type: 'array' })], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
  }

  const SNAPSHOT_FALLBACK_CSS = 'body{margin:0;font-family:"Microsoft YaHei",sans-serif;background:#f4f0e6;color:#1c2a23}.report-root{max-width:1120px;margin:0 auto;padding:24px}.report-cover{padding:28px;background:#173a2e;color:#f4efe2;border-radius:16px}.kpi-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:12px 0}.kpi-card,.report-section,.panel,.chart-card{background:#fbf9f3;border:1px solid #d8d1bf;border-radius:12px;padding:14px;margin-bottom:12px}.report-table{width:100%;border-collapse:collapse;font-size:12px}.report-table th,.report-table td{border:1px solid #d8d1bf;padding:4px 6px;text-align:right}.report-table th:first-child,.report-table td:first-child{text-align:left}.report-section{display:block}';

  function buildSnapshotHtml(r, css) {
    const root = $('reportRoot');
    const markup = root ? root.innerHTML : '';
    const sprite = document.querySelector('.svg-sprite');
    const spriteHtml = sprite ? sprite.outerHTML : '';
    const title = `${r.state.projName} · 财务评估报告`;
    const extraCss = `
      .sidebar,.sidebar-overlay,.topbar,.app-footer,.toast,.modal-backdrop,#viewInput{display:none!important}
      .main-shell{margin-left:0!important}
      .content{max-width:1180px!important;margin:0 auto!important;padding:32px 28px 56px!important}
      .report-toc{top:0!important}
      .report-root{animation:none!important}
      @media(max-width:760px){.content{padding:18px 12px 40px!important}}
      @media print{.main-shell{margin:0!important}.content{max-width:none!important;padding:0!important}.report-toc{display:none!important}}
    `;
    const script = `
      (function () {
        var tocs = Array.prototype.slice.call(document.querySelectorAll('.report-toc [data-target]'));
        tocs.forEach(function (btn) {
          btn.addEventListener('click', function () {
            var target = document.getElementById(btn.getAttribute('data-target'));
            if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
            tocs.forEach(function (b) { b.classList.toggle('is-active', b === btn); });
          });
        });
        Array.prototype.forEach.call(document.querySelectorAll('details.statement'), function (d) { d.open = true; });
        Array.prototype.forEach.call(document.querySelectorAll('[data-report-action]'), function (el) { el.remove(); });
      })();
    `;
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>${css || SNAPSHOT_FALLBACK_CSS}
${extraCss}</style>
</head>
<body>
${spriteHtml}
<div class="app-shell"><div class="main-shell"><div class="content"><section class="view" id="viewReport"><div id="reportRoot">${markup}</div></section></div></div></div>
<script>${script}<\/script>
</body>
</html>`;
  }

  async function fetchSnapshotCss() {
    try {
      const link = document.querySelector('link[rel="stylesheet"]');
      const href = link && link.href ? link.href : 'assets/styles.css';
      const res = await fetch(href, { cache: 'force-cache' });
      if (!res.ok) throw new Error('stylesheet request failed');
      return await res.text();
    } catch (error) {
      const link = document.querySelector('link[rel="stylesheet"]');
      return link && link.href ? `@import url("${link.href}");\n${SNAPSHOT_FALLBACK_CSS}` : SNAPSHOT_FALLBACK_CSS;
    }
  }

  async function handleExport(kind) {
    if (!reportData) { showToast('请先生成评估报告'); return; }
    if (exportBusy) return;
    if (kind === 'pdf') {
      showToast('已打开打印预览，可选择“另存为 PDF”');
      setTimeout(() => window.print(), 80);
      return;
    }
    const r = reportData;
    const base = safeFileName(r.state.projName, '项目') + '_财务评估报告';
    const menuButton = document.querySelector(`#exportMenu [data-export="${kind}"]`);
    exportBusy = true;
    if (menuButton) menuButton.disabled = true;
    try {
      if (kind === 'word') {
        showToast('正在生成 Word 文档…');
        const D = await loadVendor('docx', 'vendor/docx.umd.js');
        const blob = await buildDocxBlob(r, D);
        downloadBlob(base + '.docx', blob);
        showToast('Word 文档已下载');
      } else if (kind === 'excel') {
        showToast('正在生成 Excel 工作簿…');
        const XLSX = await loadVendor('XLSX', 'vendor/xlsx.full.min.js');
        downloadBlob(base + '.xlsx', buildXlsxBlob(r, XLSX));
        showToast('Excel 工作簿已下载');
      } else if (kind === 'html') {
        showToast('正在生成网页快照…');
        const css = await fetchSnapshotCss();
        downloadBlob(base + '.html', new Blob([buildSnapshotHtml(r, css)], { type: 'text/html;charset=utf-8' }));
        showToast('网页快照已下载');
      }
    } catch (error) {
      console.error('导出失败', error);
      showToast('导出失败：' + (error && error.message ? error.message : '请稍后重试'));
    } finally {
      exportBusy = false;
      if (menuButton) menuButton.disabled = false;
    }
  }

  /* ============================== 弹窗、下拉与侧栏 ============================== */
  function openConfirm(config) {
    return new Promise(resolve => {
      const backdrop = $('modalBackdrop');
      const title = $('modalTitle');
      const text = $('modalText');
      const ok = $('modalOk');
      const cancel = $('modalCancel');
      if (!backdrop || !title || !text || !ok || !cancel) { resolve(window.confirm(config.text || config.title || '确认？')); return; }
      modalResolver = resolve;
      modalLastFocus = document.activeElement;
      title.textContent = config.title || '确认操作';
      text.textContent = config.text || '';
      ok.textContent = config.okText || '确定';
      ok.classList.toggle('btn-primary', true);
      backdrop.hidden = false;
      setTimeout(() => ok.focus(), 20);
    });
  }

  function closeModal(result) {
    const backdrop = $('modalBackdrop');
    if (backdrop) backdrop.hidden = true;
    const resolver = modalResolver;
    modalResolver = null;
    if (modalLastFocus && typeof modalLastFocus.focus === 'function') {
      try { modalLastFocus.focus(); } catch (error) { /* noop */ }
    }
    modalLastFocus = null;
    if (resolver) resolver(!!result);
  }

  function showToast(message) {
    const toast = $('toast');
    const text = $('toastText');
    if (!toast || !text) return;
    text.textContent = message;
    toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 2800);
  }

  function toggleDropdown(dropdown, button, force) {
    if (!dropdown || !button) return;
    const isOpen = dropdown.classList.contains('is-open');
    const nextOpen = force === undefined ? !isOpen : !!force;
    document.querySelectorAll('.dropdown.is-open').forEach(other => {
      if (other !== dropdown) {
        other.classList.remove('is-open');
        const otherBtn = other.querySelector('button[aria-expanded]');
        if (otherBtn) otherBtn.setAttribute('aria-expanded', 'false');
      }
    });
    dropdown.classList.toggle('is-open', nextOpen);
    button.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
  }

  function closeAllDropdowns() {
    document.querySelectorAll('.dropdown.is-open').forEach(dropdown => {
      dropdown.classList.remove('is-open');
      const btn = dropdown.querySelector('button[aria-expanded]');
      if (btn) btn.setAttribute('aria-expanded', 'false');
    });
  }

  function openSidebar() {
    $('sidebar').classList.add('is-open');
    document.body.classList.add('sidebar-open');
    const btn = $('btnMenu');
    if (btn) btn.setAttribute('aria-expanded', 'true');
  }

  function closeSidebar() {
    $('sidebar').classList.remove('is-open');
    document.body.classList.remove('sidebar-open');
    const btn = $('btnMenu');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  /* ============================== 报告目录滚动高亮 ============================== */
  let tocTick = false;
  function updateTocActive() {
    if (currentView !== 'report') return;
    const sections = [...document.querySelectorAll('#reportRoot .report-section')];
    if (!sections.length) return;
    const offset = (window.innerWidth <= 980 ? 65 : 72) + 74;
    let active = sections[0].id;
    for (const section of sections) {
      if (section.getBoundingClientRect().top <= offset + 6) active = section.id;
      else break;
    }
    document.querySelectorAll('#reportRoot .report-toc [data-target]').forEach(btn => {
      btn.classList.toggle('is-active', btn.dataset.target === active);
    });
  }

  /* ============================== 事件绑定 ============================== */
  function bindEvents() {
    document.querySelectorAll('[data-view]').forEach(el => {
      el.addEventListener('click', event => {
        event.preventDefault();
        switchView(el.dataset.view);
      });
    });
    $('btnTopGenerate').addEventListener('click', () => generateReport());
    $('btnBackToInput').addEventListener('click', () => setView('input'));
    $('btnMenu').addEventListener('click', openSidebar);
    $('btnSidebarClose').addEventListener('click', closeSidebar);
    $('sidebarOverlay').addEventListener('click', closeSidebar);

    $('formRoot').addEventListener('input', handleFormInput);
    $('formRoot').addEventListener('change', handleFormChange);
    $('formRoot').addEventListener('click', handleFormClick);

    $('inputNav').addEventListener('click', event => {
      const tab = event.target.closest('[data-section-index]');
      if (tab) gotoSection(Number(tab.dataset.sectionIndex));
    });

    $('btnPreset').addEventListener('click', event => {
      event.stopPropagation();
      toggleDropdown($('presetDropdown'), $('btnPreset'));
    });
    $('presetMenu').addEventListener('click', event => {
      const presetBtn = event.target.closest('[data-preset]');
      if (presetBtn) applyPreset(presetBtn.dataset.preset);
    });
    $('btnReset').addEventListener('click', resetToDefault);

    $('btnExport').addEventListener('click', event => {
      event.stopPropagation();
      toggleDropdown($('exportDropdown'), $('btnExport'));
    });
    $('exportMenu').addEventListener('click', event => {
      const exportBtn = event.target.closest('[data-export]');
      if (!exportBtn) return;
      closeAllDropdowns();
      handleExport(exportBtn.dataset.export);
    });

    document.addEventListener('click', event => {
      if (!event.target.closest('.dropdown')) closeAllDropdowns();
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        if (!$('modalBackdrop').hidden) closeModal(false);
        closeAllDropdowns();
        closeSidebar();
      }
    });

    $('modalOk').addEventListener('click', () => closeModal(true));
    $('modalCancel').addEventListener('click', () => closeModal(false));
    $('modalBackdrop').addEventListener('click', event => {
      if (event.target === $('modalBackdrop')) closeModal(false);
    });

    $('reportRoot').addEventListener('click', event => {
      const targetBtn = event.target.closest('[data-target]');
      if (targetBtn) {
        const target = document.getElementById(targetBtn.dataset.target);
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'start' });
          document.querySelectorAll('#reportRoot .report-toc [data-target]').forEach(btn => btn.classList.toggle('is-active', btn === targetBtn));
        }
        return;
      }
      const actionBtn = event.target.closest('[data-report-action]');
      if (actionBtn) {
        const action = actionBtn.dataset.reportAction;
        if (action === 'toggle-statements') {
          const statements = [...document.querySelectorAll('#reportRoot details.statement')];
          const anyClosed = statements.some(d => !d.open);
          statements.forEach(d => { d.open = anyClosed; });
          actionBtn.textContent = anyClosed ? '收起全部' : '展开全部';
        } else if (action === 'back-input') {
          setView('input');
        }
      }
    });

    window.addEventListener('scroll', () => {
      if (tocTick) return;
      tocTick = true;
      requestAnimationFrame(() => { tocTick = false; updateTocActive(); });
    }, { passive: true });
    window.addEventListener('popstate', syncFromLocation);
    window.addEventListener('resize', () => {
      if (window.innerWidth > 980) closeSidebar();
    });
    window.addEventListener('beforeprint', () => {
      document.querySelectorAll('#reportRoot details.statement').forEach(d => { d.dataset.printOpen = d.open ? '1' : '0'; d.open = true; });
    });
    window.addEventListener('afterprint', () => {
      document.querySelectorAll('#reportRoot details.statement').forEach(d => { d.open = d.dataset.printOpen === '1'; });
    });
  }

  /* ============================== 启动 ============================== */
  function init() {
    const saved = readStorage();
    const hydrated = hydrateState(saved);
    if (!hydrated) state = E.normalizeState(clone(DEFAULTS));
    renderPreviews();
    renderForm();
    bindEvents();
    refreshLive();
    initialized = true;
    if (saved && saved.savedAt) {
      setSaveState('saved', new Date(saved.savedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }));
    } else {
      setSaveState('saved');
    }
    if (window.location.hash === '#report') {
      if (!generateReport(false)) {
        try { history.replaceState({ view: 'input' }, '', '#input'); } catch (error) { /* noop */ }
        setView('input', { push: false, scroll: false });
      }
    } else {
      setView('input', { push: false, scroll: false });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
