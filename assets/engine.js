'use strict';
/* =========================================================================
   衡策 · 项目财务评估 —— 计算引擎
   依据《建设项目经济评价方法与参数》（第三版）及项目财务评估常用方法编制。
   支持自定义建设期 / 运营期、等额本金 / 等额本息、现行规范 / 对照口径，
   并输出融资前、资本金现金流与完整辅助报表所需数据。
   ========================================================================= */

const LABELS = {
  instRate: '安装费率', freightRate: '设备运杂费率', basicRsv: '基本预备费率', priceRsv: '涨价预备费率',
  landFee: '土地征用费', startupFee: '开办费', patentFee: '专利及技术使用费', ltRate: '长期借款利率',
  depYears: '固定资产折旧年限', salvageRate: '折旧残值率', assetRecoveryRatio: '期末净回收比例',
  landDepYears: '土地折旧年限', patentAmortYears: '无形资产摊销年限', startupAmortYears: '开办费摊销年限',
  designQty: '年设计产量', unitMat: '单位原材料成本', unitFuel: '单位燃料动力成本', staff: '员工人数',
  wage: '人均年工资福利', repairRate: '修理费率', otherRate: '其他费用综合费率', price: '产品含税单价',
  vatRate: '增值税率', cityTax: '城市维护建设税率', eduTax: '教育费附加率', dAr: '应收账款周转天数',
  dMat: '原材料周转天数', dFuel: '燃料周转天数', dWip: '在产品周转天数', dFg: '产成品周转天数',
  dCash: '现金周转天数', dAp: '应付账款周转天数', wcLoanRate: '流动资金借款利率',
  wcLoanRatio: '流动资金借款比例', incomeTax: '所得税率', surplusR: '盈余公积比例', welfareR: '公益金比例',
  ptBase: '静态回收期基准', pdBase: '动态回收期基准',
};

const OPTION_LABELS = {
  repayMethod: { equalPrincipal: '等额本金', equalInstallment: '等额本息' },
  buildIntMode: { half: '当年借款按半年计息', full: '当年借款全年计息' },
  vatMethod: { general: '一般计税', simple: '简易计税' },
  caliber: { current: '现行规范口径', legacy: '原表对照口径' },
  cashFlowTiming: { opening: '年初投入', yearEnd: '年末归集' },
  taxLossMode: { none: '不结转（教学简化）', fiveYears: '5 年亏损结转' },
};

const fmt = (value, digits = 2) => {
  if (value == null || !Number.isFinite(value)) return '—';
  return value.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
};
const fmtInt = value => (value == null || !Number.isFinite(value) ? '—' : fmt(value, 0));
const pct = (value, digits = 1) => (value == null || !Number.isFinite(value) ? '—' : (value * 100).toFixed(digits) + '%');
const f2 = value => fmt(value, 2);
const pc = (value, digits = 2) => (value == null || !Number.isFinite(value) ? '—' : (value * 100).toFixed(digits) + '%');

function npv(rate, cfs) {
  let sum = 0;
  for (let t = 0; t < cfs.length; t++) sum += cfs[t] / Math.pow(1 + rate, t);
  return sum;
}

function irrResult(cfs) {
  if (!cfs.every(Number.isFinite)) return { value: NaN, status: 'range' };
  const first = cfs.findIndex(value => value !== 0);
  if (first < 0 || !cfs.some(value => value < 0) || !cfs.some(value => value > 0)) {
    return { value: NaN, status: 'noSignChange' };
  }
  const flows = cfs.slice(first);
  while (flows[flows.length - 1] === 0) flows.pop();
  let previous = Math.sign(flows[0]);
  let changes = 0;
  for (const value of flows) {
    if (value === 0) continue;
    const sign = Math.sign(value);
    if (sign !== previous) changes++;
    previous = sign;
  }
  if (changes > 1) return { value: NaN, status: 'nonConventional' };
  if (flows[0] > 0) return { value: NaN, status: 'financing' };
  if (flows.reduce((sum, value) => sum + value, 0) === 0) return { value: 0, status: 'ok' };

  const terms = flows.flatMap((value, year) => (value === 0 ? [] : [{ year, sign: Math.sign(value), log: Math.log(Math.abs(value)) }]));
  const residual = logRate => {
    const exponents = terms.map(term => term.log - term.year * logRate);
    const maxExponent = Math.max(...exponents);
    let sum = 0;
    let total = 0;
    for (let i = 0; i < terms.length; i++) {
      const weight = Math.exp(exponents[i] - maxExponent);
      sum += weight * terms[i].sign;
      total += weight;
    }
    return sum / total;
  };
  let lo = Math.log(Number.EPSILON / 2);
  let hi = Math.log(Number.MAX_VALUE);
  if (residual(lo) < 0 || residual(hi) > 0) return { value: NaN, status: 'range' };
  for (let i = 0; i < 100; i++) {
    const mid = lo + (hi - lo) / 2;
    if (mid === lo || mid === hi) break;
    if (residual(mid) > 0) lo = mid;
    else hi = mid;
  }
  const value = Math.expm1(lo + (hi - lo) / 2);
  if (!Number.isFinite(value) || value <= -1 || Math.abs(residual(Math.log1p(value))) > 1e-8) {
    return { value: NaN, status: 'range' };
  }
  return { value, status: 'ok' };
}

const IRR_REASON = {
  noSignChange: '现金流缺少正、负两种符号',
  nonConventional: '现金流多次变号，无法用单一 IRR 评价',
  financing: '现金流先流入后流出，属于融资型现金流',
  range: '超出可可靠求解的数值范围',
};
const irrDisplay = (value, status) => (status === 'ok' ? pc(value) : (IRR_REASON[status] || '无法确定'));

function calculateIncomeTax(profit, rates, lossYears) {
  const losses = [];
  const tax = [];
  const used = [];
  const taxable = [];
  const remaining = [];
  for (let year = 0; year < profit.length; year++) {
    while (losses.length && year - losses[0].year > lossYears) losses.shift();
    let income = Math.max(profit[year], 0);
    const before = income;
    while (income > 0 && losses.length) {
      const covered = Math.min(income, losses[0].amount);
      income -= covered;
      losses[0].amount -= covered;
      if (losses[0].amount === 0) losses.shift();
    }
    if (lossYears > 0 && profit[year] < 0) losses.push({ year, amount: -profit[year] });
    used.push(before - income);
    taxable.push(income);
    tax.push(income * rates[year]);
    remaining.push(losses.reduce((total, loss) => total + loss.amount, 0));
  }
  return { tax, used, taxable, remaining };
}

/* 回收期：cfs 下标 0 为建设期第 1 年，返回从建设起点起算的年数。 */
function payback(cfs, rate = 0, legacy = false) {
  let cum = 0;
  for (let t = 0; t < cfs.length; t++) {
    const cf = cfs[t] / Math.pow(1 + rate, t);
    const prev = cum;
    cum += cf;
    if (cum >= 0 && cf > 0 && t > 0 && (legacy || prev < 0)) {
      return t - (legacy ? 0 : 1) + Math.abs(prev) / cf;
    }
  }
  return NaN;
}

function resizeArr(arr, len, fill) {
  arr = Array.isArray(arr) ? arr.slice(0, len) : [];
  while (arr.length < len) arr.push(typeof fill === 'function' ? fill(arr.length) : fill);
  return arr;
}

function normalizeState(state) {
  const s = Object.assign(clonePlain(DEFAULTS), state || {});
  s.buildYears = Math.min(10, Math.max(1, Math.round(+s.buildYears) || 2));
  s.opYears = Math.min(30, Math.max(1, Math.round(+s.opYears) || 4));
  s.incomeTaxRates = resizeArr(s.incomeTaxRates, s.opYears, () => null);
  if (s.taxLossMode === undefined) s.taxLossMode = 'none';
  s.load = resizeArr(s.load, s.opYears, i => (i === 0 ? 0.6 : i === 1 ? 0.8 : 1));
  s.invSplit = resizeArr(s.invSplit, s.buildYears, (i) => (i < 2 ? 0.5 : 0));
  s.loanRatio = resizeArr(s.loanRatio, s.buildYears, () => 0.5);
  s.repayYears = Math.min(Math.max(1, Math.round(+s.repayYears) || s.opYears), s.opYears);
  if (!s.repayMethod) s.repayMethod = 'equalPrincipal';
  if (!s.buildIntMode) s.buildIntMode = 'half';
  if (!s.caliber) s.caliber = 'current';
  if (s.cashFlowTiming === undefined) s.cashFlowTiming = 'opening';
  if (!s.province) s.province = '北京市';
  if (!s.location) s.location = 'urban';
  if (!s.industryKey) s.industryKey = 'manufacturing';
  if (!RULES.provinces.includes(s.province)) s.province = '北京市';
  if (!RULES.locationCategories.some(l => l.key === s.location)) s.location = 'urban';
  const industry = RULES.industries.find(i => i.key === s.industryKey);
  if (!industry) s.industryKey = 'manufacturing';
  if (!s.projIndustry) s.projIndustry = (RULES.industries.find(i => i.key === s.industryKey) || RULES.industries[0]).name;
  s.repayYears = Math.min(Math.max(1, Math.round(+s.repayYears) || s.opYears), s.opYears);
  return s;
}

const cloneState = value => clonePlain(value);

/* ============================ 核心模型 ============================ */
function computeModel(s, mult) {
  mult = mult || {};
  const kI = mult.inv ?? 1;
  const kC = mult.opc ?? 1;
  const kR = mult.rev ?? 1;
  const nB = s.buildYears;
  const nO = s.opYears;
  const load = s.load;
  const isCurrent = s.caliber !== 'legacy';

  /* ---------- 建设投资 ---------- */
  const eng = s.engItems.map(it => {
    const build = it.qty * it.price / 10000 * kI;
    const equip = it.equip * kI;
    const inst = equip * (1 - s.freightRate) * s.instRate;
    return { name: it.name, build, equip, inst, total: build + equip + inst };
  });
  const gBuild = eng.reduce((a, r) => a + r.build, 0);
  const gEquip = eng.reduce((a, r) => a + r.equip, 0);
  const gInst = eng.reduce((a, r) => a + r.inst, 0);
  const gEng = gBuild + gEquip + gInst;
  const land = s.landFee * kI;
  const startup = s.startupFee * kI;
  const patent = s.patentFee * kI;
  const gOther = land + startup + patent;
  const rsvBasic = (gEng + gOther) * s.basicRsv;
  const rsvPrice = gEng * s.priceRsv;
  const rsv = rsvBasic + rsvPrice;
  const conInv = gEng + gOther + rsv;

  /* ---------- 资金筹措与建设期利息 ---------- */
  const splitSum = s.invSplit.reduce((a, b) => a + b, 0);
  if (!Number.isFinite(splitSum) || !(splitSum > 0) || !s.invSplit.every(v => Number.isFinite(v) && v >= 0)) {
    throw new RangeError('各年建设投资比例须为非负数，且合计大于 0');
  }
  const invY = s.invSplit.map(x => conInv * (x / splitSum));
  const loanY = invY.map((v, t) => v * (+(s.loanRatio[t] ?? 0) || 0));
  const capBuildY = invY.map((v, t) => v - loanY[t]);
  const half = s.buildIntMode === 'half' ? 0.5 : 1;
  const intBuild = [];
  for (let t = 0; t < nB; t++) {
    let base = loanY[t] * half;
    for (let k = 0; k < t; k++) base += loanY[k] + intBuild[k];
    intBuild.push(base * s.ltRate);
  }
  const buildIntTotal = intBuild.reduce((a, b) => a + b, 0);
  const fundTotalY = invY.map((v, t) => v + intBuild[t]);

  /* ---------- 折旧与摊销 ---------- */
  const fa1Base = gBuild + rsv;
  const fa1_0 = fa1Base + buildIntTotal;
  const fa2_0 = gEquip + gInst;
  const fa3_0 = land;
  const faTotal = fa1_0 + fa2_0 + fa3_0;
  const dep1Y = [];
  const dep2Y = [];
  const dep3Y = [];
  const depTotY = [];
  const faNet = [];
  const aiDepY = [];
  let cumDep = 0;
  let cumAiDep = 0;
  for (let y = 0; y < nO; y++) {
    const buildingDepFactor = (1 - s.salvageRate) / s.depYears * Math.max(0, Math.min(1, s.depYears - y));
    const d1 = fa1_0 * buildingDepFactor;
    const d2 = fa2_0 * buildingDepFactor;
    const d3 = fa3_0 / s.landDepYears * Math.max(0, Math.min(1, s.landDepYears - y));
    dep1Y.push(d1);
    dep2Y.push(d2);
    dep3Y.push(d3);
    const d = d1 + d2 + d3;
    depTotY.push(d);
    cumDep += d;
    faNet.push(faTotal - cumDep);
    const aiDep = fa1Base * buildingDepFactor + d2 + d3;
    aiDepY.push(aiDep);
    cumAiDep += aiDep;
  }

  const amPatent = s.patentAmortYears > 0 ? patent / s.patentAmortYears : 0;
  const amStartup = s.startupAmortYears > 0 ? startup / s.startupAmortYears : 0;
  const patentAmY = [];
  const startupAmY = [];
  const amortY = [];
  const iaNet = [];
  let cumAm = 0;
  for (let y = 0; y < nO; y++) {
    patentAmY.push(amPatent * Math.max(0, Math.min(1, s.patentAmortYears - y)));
    startupAmY.push(amStartup * Math.max(0, Math.min(1, s.startupAmortYears - y)));
    const a = patentAmY[y] + startupAmY[y];
    amortY.push(a);
    cumAm += a;
    iaNet.push(Math.max(0, patent + startup - cumAm));
  }

  /* ---------- 经营成本 ---------- */
  const matY = load.map(l => s.designQty * s.unitMat * l * kC);
  const fuelY = load.map(l => s.designQty * s.unitFuel * l * kC);
  const wagY = load.map(l => s.staff * s.wage * l * kC);
  const operatingCosts = depY => {
    const repY = depY.map(dep => dep * s.repairRate * kC);
    const othY = load.map((l, y) => (matY[y] + fuelY[y] + wagY[y] + repY[y]) * s.otherRate);
    const opcY = load.map((l, y) => matY[y] + fuelY[y] + wagY[y] + repY[y] + othY[y]);
    return { repY, othY, opcY };
  };
  const { repY, othY, opcY } = operatingCosts(depTotY);
  const aiCosts = isCurrent ? operatingCosts(aiDepY) : { repY, othY, opcY };
  const aiOpcY = aiCosts.opcY;

  /* ---------- 流动资金 ---------- */
  const tn = {
    ar: 360 / s.dAr, mat: 360 / s.dMat, fuel: 360 / s.dFuel, wip: 360 / s.dWip,
    fg: 360 / s.dFg, cash: 360 / s.dCash, ap: 360 / s.dAp,
  };
  const invMatY = matY.map(v => v / tn.mat);
  const invFuelY = fuelY.map(v => v / tn.fuel);
  const apY = load.map((l, y) => (matY[y] + fuelY[y]) / tn.ap);
  const changes = values => values.map((v, y) => v - (values[y - 1] ?? 0));
  const workingCapital = ({ opcY, repY, othY }) => {
    const arY = opcY.map(v => v / tn.ar);
    const invWipY = load.map((l, y) => (matY[y] + fuelY[y] + wagY[y] + repY[y]) / tn.wip);
    const invFgY = opcY.map(v => v / tn.fg);
    const invY2 = load.map((l, y) => invMatY[y] + invFuelY[y] + invWipY[y] + invFgY[y]);
    const cashY = load.map((l, y) => (wagY[y] + othY[y]) / tn.cash);
    const caY = load.map((l, y) => arY[y] + invY2[y] + cashY[y]);
    return { arY, invWipY, invFgY, invY2, cashY, caY, wcY: caY.map((v, y) => v - apY[y]) };
  };
  const { arY, invWipY, invFgY, invY2, cashY, caY, wcY } = workingCapital({ opcY, repY, othY });
  const aiWcY = isCurrent ? workingCapital(aiCosts).wcY : wcY;
  const wcIncY = changes(wcY);
  const aiWcIncY = changes(aiWcY);
  const wcLoanBalY = wcY.map(v => (isCurrent ? Math.max(v, 0) : v) * s.wcLoanRatio);
  const wcLoanY = changes(wcLoanBalY);
  const wcDrawY = wcLoanY.map(v => (isCurrent ? Math.max(v, 0) : v));
  const wcEarlyRepayY = wcLoanY.map(v => (isCurrent ? Math.max(-v, 0) : 0));
  const wcFinalRepay = isCurrent ? wcLoanBalY[nO - 1] : 0;
  const wcPrincipalY = wcEarlyRepayY.map((v, y) => v + (y === nO - 1 ? wcFinalRepay : 0));
  const wcIntY = wcLoanBalY.map(v => v * s.wcLoanRate);

  /* ---------- 长期借款还本付息 ---------- */
  const ltP0 = loanY.reduce((a, b) => a + b, 0) + buildIntTotal;
  const nRep = Math.min(Math.max(1, Math.round(s.repayYears) || 1), nO);
  const repayY = [];
  const ltIntY = [];
  const ltBalY = [];
  const installments = s.repayMethod === 'equalInstallment';
  const rate = s.ltRate;
  const per = ltP0 / nRep;
  const annuity = installments ? (rate === 0 ? per : ltP0 * (rate / -Math.expm1(-nRep * Math.log1p(rate)))) : null;
  let bal = ltP0;
  for (let y = 0; y < nO; y++) {
    const interest = y < nRep ? bal * rate : 0;
    const principal = y >= nRep ? 0 : y === nRep - 1 ? bal : Math.min(bal, installments ? Math.max(0, annuity - interest) : per);
    ltIntY.push(interest);
    repayY.push(principal);
    bal -= principal;
    ltBalY.push(bal);
  }
  const intTotalY = load.map((l, y) => ltIntY[y] + wcIntY[y]);
  const debtPrincipalY = repayY.map((v, y) => v + wcPrincipalY[y]);
  const debtServiceY = debtPrincipalY.map((v, y) => v + intTotalY[y]);

  /* ---------- 总成本费用 ---------- */
  const totCostY = load.map((l, y) => opcY[y] + depTotY[y] + amortY[y] + intTotalY[y]);
  const fixCostY = load.map((l, y) => repY[y] * (isCurrent ? 1 + s.otherRate : 1) + depTotY[y] + amortY[y] + intTotalY[y]);
  const varCostY = load.map((l, y) => totCostY[y] - fixCostY[y]);

  /* ---------- 营业收入、增值税与附加 ---------- */
  const grossRevY = load.map(l => s.designQty * s.price * l * kR);
  const revY = isCurrent ? grossRevY.map(v => v / (1 + s.vatRate)) : grossRevY;
  const outputVatY = revY.map(v => (isCurrent ? v * s.vatRate : 0));
  const matVatRate = s.matVatRate ?? s.vatRate;
  const fuelVatRate = s.fuelVatRate ?? s.vatRate;
  const inputVatY = matY.map((v, y) => (isCurrent && s.vatMethod !== 'simple' ? v * matVatRate + fuelY[y] * fuelVatRate : 0));
  const vatCreditY = [];
  const vatY = revY.map((v, y) => {
    if (!isCurrent) {
      vatCreditY.push(0);
      return Math.max(v - matY[y] - fuelY[y], 0) * s.vatRate / (1 + s.vatRate);
    }
    const net = outputVatY[y] - inputVatY[y] - (vatCreditY[y - 1] ?? 0);
    vatCreditY.push(Math.max(-net, 0));
    return Math.max(net, 0);
  });
  const vatCreditChangeY = changes(vatCreditY);
  const cityY = vatY.map(v => v * s.cityTax);
  const eduY = vatY.map(v => v * s.eduTax);
  const taxSurY = vatY.map((v, y) => (isCurrent ? 0 : v) + cityY[y] + eduY[y]);

  /* ---------- 利润与利润分配 ---------- */
  const profitY = load.map((l, y) => revY[y] - taxSurY[y] - totCostY[y]);
  const incomeTaxRates = load.map((_, y) => s.incomeTaxRates?.[y] ?? s.incomeTax);
  const taxLossYears = isCurrent && s.taxLossMode === 'fiveYears' ? 5 : 0;
  const equityTax = calculateIncomeTax(profitY, incomeTaxRates, taxLossYears);
  const aiTax = isCurrent
    ? calculateIncomeTax(revY.map((v, y) => v - taxSurY[y] - aiOpcY[y] - aiDepY[y] - amortY[y]), incomeTaxRates, taxLossYears)
    : equityTax;
  const incTaxY = equityTax.tax;
  const aiTaxY = aiTax.tax;
  const netProfitY = load.map((l, y) => profitY[y] - incTaxY[y]);
  const surplusY = netProfitY.map(v => Math.max(v, 0) * s.surplusR);
  const welfareY = netProfitY.map(v => Math.max(v, 0) * s.welfareR);
  const undistY = load.map((l, y) => netProfitY[y] - surplusY[y] - welfareY[y]);
  const cumUndistY = [];
  undistY.reduce((a, v, y) => ((cumUndistY[y] = a + v), a + v), 0);

  /* ---------- 现金流量表 ---------- */
  const P = nB + nO + 1;
  const yearEnd = s.cashFlowTiming === 'yearEnd';
  const buildStart = yearEnd ? 1 : 0;
  const workingStart = nB + buildStart;
  const legacyPayback = !isCurrent && !yearEnd;
  const bookFA = Math.max(0, faNet[nO - 1]);
  const recoveryRatio = isCurrent ? (s.assetRecoveryRatio ?? 1) : 1;
  const salvageFA = bookFA * recoveryRatio;
  const aiSalvageFA = isCurrent ? Math.max(0, fa1Base + fa2_0 + fa3_0 - cumAiDep) * recoveryRatio : salvageFA;
  const wcRecover = wcY[nO - 1];
  const aiWcRecover = aiWcY[nO - 1];
  const capWcY = wcIncY.map((v, y) => v - wcLoanY[y]);
  const capWcCashY = wcIncY.map((v, y) => v - wcDrawY[y]);

  const z = () => new Array(P).fill(0);
  const aiIn = z();
  const aiOut = z();
  const eqIn = z();
  const eqOut = z();
  for (let t = 0; t < nB; t++) {
    aiOut[t + buildStart] += isCurrent ? invY[t] : fundTotalY[t];
    eqOut[t + buildStart] += capBuildY[t];
  }
  for (let y = 0; y < nO; y++) {
    const p = y + nB + 1;
    const isFinal = y === nO - 1;
    aiIn[p] += revY[y] + (isFinal ? aiSalvageFA + aiWcRecover : 0);
    aiOut[p] += aiOpcY[y] + taxSurY[y] + aiTaxY[y] + vatCreditChangeY[y];
    aiOut[workingStart + y] += aiWcIncY[y];
    eqIn[p] += revY[y] + (isFinal ? salvageFA + wcRecover : 0);
    const interest = isCurrent ? intTotalY[y] : ltIntY[y];
    eqOut[p] += repayY[y] + interest + opcY[y] + taxSurY[y] + incTaxY[y] + vatCreditChangeY[y];
    eqOut[workingStart + y] += capWcCashY[y] + wcEarlyRepayY[y];
  }
  eqOut[P - 1] += wcFinalRepay;
  const aiCf = aiIn.map((v, p) => v - aiOut[p]);
  const aiCfPre = aiCf.map((v, p) => v + (p >= nB + 1 ? aiTaxY[p - nB - 1] : 0));
  const eqCf = eqIn.map((v, p) => v - eqOut[p]);
  const eqCfPre = eqCf.map((v, p) => v + (p >= nB + 1 ? incTaxY[p - nB - 1] : 0));
  const cum = arr => {
    const result = [];
    arr.reduce((prev, value, index) => ((result[index] = prev + value), prev + value), 0);
    return result;
  };

  /* ---------- 评价指标 ---------- */
  const i0 = s.i0;
  const i0Pre = s.i0Pre ?? i0;
  const i0Equity = s.i0Equity ?? i0;
  const investmentIndicators = (after, pre, afterRate, preRate) => {
    const afterIrr = irrResult(after);
    const preIrr = irrResult(pre);
    const npvAfter = npv(afterRate, after);
    const npvPre = npv(preRate, pre);
    if (!Number.isFinite(npvAfter) || !Number.isFinite(npvPre)) {
      throw new RangeError('现金流或折现结果超出数值范围，请检查金额单位、经营期年数与基准收益率');
    }
    return {
      npv: npvAfter, npvPre, irr: afterIrr.value, irrStatus: afterIrr.status,
      irrPre: preIrr.value, irrPreStatus: preIrr.status,
      pt: payback(after, 0, legacyPayback), ptPre: payback(pre, 0, legacyPayback),
      pd: payback(after, afterRate, legacyPayback), pdPre: payback(pre, preRate, legacyPayback),
    };
  };

  const M = {
    eng, gBuild, gEquip, gInst, gEng, land, startup, patent, gOther, rsvBasic, rsvPrice, rsv, conInv,
    invY, loanY, capBuildY, intBuild, buildIntTotal, fundTotalY,
    fa1Base, fa1_0, fa2_0, fa3_0, dep1Y, dep2Y, dep3Y, depTotY, faTotal, faNet,
    amPatent, amStartup, patentAmY, startupAmY, amortY, iaNet,
    matY, fuelY, wagY, repY, othY, opcY, aiOpcY,
    tn, arY, invMatY, invFuelY, invWipY, invFgY, invY2, cashY, caY, apY, wcY, aiWcY, wcIncY, wcLoanY, wcIntY,
    wcDrawY, wcEarlyRepayY, wcFinalRepay, wcPrincipalY, debtPrincipalY, debtServiceY,
    ltP0, repayY, ltIntY, ltBalY, intTotalY, annuity, nRep,
    totCostY, fixCostY, varCostY, revY, grossRevY, vatY, outputVatY, inputVatY, vatCreditY, vatCreditChangeY,
    cityY, eduY, taxSurY,
    profitY, incTaxY, incomeTaxRates, equityTax, aiTax, aiTaxY, taxLossYears, netProfitY, surplusY, welfareY,
    undistY, cumUndistY,
    bookFA, salvageFA, wcRecover, capWcY, capWcCashY, aiWcIncY, aiWcRecover, aiSalvageFA,
    yearEnd, buildStart, workingStart, legacyPayback,
    aiIn, aiOut, aiCf, aiCfPre, aiCum: cum(aiCf), aiCumPre: cum(aiCfPre),
    eqIn, eqOut, eqCf, eqCfPre, eqCum: cum(eqCf), eqCumPre: cum(eqCfPre),
    ind: {
      ai: investmentIndicators(aiCf, aiCfPre, i0, i0Pre),
      eq: investmentIndicators(eqCf, eqCfPre, i0Equity, i0Equity),
    },
  };

  M.totalInv = conInv + buildIntTotal + wcY[nO - 1];
  const fullYear = load.findIndex(l => l >= 1 - 1e-9);
  const ny = isCurrent ? (fullYear >= 0 ? fullYear : load.indexOf(Math.max(...load))) : (nO >= 3 ? 2 : nO - 1);
  M.normalY = ny;
  M.ebitNormal = profitY[ny] + (isCurrent ? intTotalY[ny] : 0);
  M.roiPre = M.ebitNormal / M.totalInv;
  M.roiAfter = netProfitY[ny] / M.totalInv;
  M.isCurrent = isCurrent;
  const capTotal = capBuildY.reduce((a, b) => a + b, 0) + capWcY.reduce((a, b) => a + b, 0);
  M.capTotal = capTotal;
  M.roeNormal = netProfitY[ny] / capTotal;

  M.bepContributionY = load.map((l, y) => {
    const contribution = revY[y] - taxSurY[y] - varCostY[y];
    return isCurrent ? (l > 0 ? contribution / l : NaN) : contribution;
  });
  M.bepY = M.bepContributionY.map((v, y) => (v > 0 ? fixCostY[y] / v : NaN));
  M.bepNormal = M.bepY[ny];
  M.bepQtyNormal = s.designQty * (isCurrent ? 1 : load[ny]) * M.bepNormal;
  M.bepRevNormal = load[ny] > 0 ? revY[ny] * M.bepNormal / (isCurrent ? load[ny] : 1) : NaN;

  /* ---------- 资金来源与运用 ---------- */
  const srcY = [];
  const useY = [];
  const surplusY2 = [];
  const cumSurplusY = [];
  let cs = 0;
  for (let y = 0; y < nO; y++) {
    const src = profitY[y] + depTotY[y] + amortY[y] + wcDrawY[y] + capWcY[y] + (y === nO - 1 ? salvageFA + wcRecover : 0);
    const use = wcIncY[y] + incTaxY[y] + debtPrincipalY[y] + vatCreditChangeY[y];
    srcY.push(src);
    useY.push(use);
    surplusY2.push(src - use);
    cs += src - use;
    cumSurplusY.push(cs);
  }
  M.srcY = srcY;
  M.useY = useY;
  M.surplusY2 = surplusY2;
  M.cumSurplusY = cumSurplusY;

  /* ---------- 资产负债表 ---------- */
  M.bs = load.map((l, y) => {
    const isFinal = y === nO - 1;
    const closed = isCurrent && isFinal;
    const ar = closed ? 0 : arY[y];
    const inv = closed ? 0 : invY2[y];
    const cash = closed ? 0 : cashY[y];
    const ap = closed ? 0 : apY[y];
    const fa = closed ? 0 : faNet[y];
    const ca = ar + inv + cash + cumSurplusY[y] + vatCreditY[y];
    let asset = ca + fa + iaNet[y];
    if (!isCurrent && isFinal) asset -= bookFA + wcRecover;
    const wcLoanBal = wcLoanBalY[y] - (isFinal ? wcFinalRepay : 0);
    const cl = ap + wcLoanBal;
    const capCum = capBuildY.reduce((a, b) => a + b, 0) + capWcY.slice(0, y + 1).reduce((a, b) => a + b, 0);
    const eqSurplus = surplusY.slice(0, y + 1).reduce((a, b) => a + b, 0);
    const eqWelfare = welfareY.slice(0, y + 1).reduce((a, b) => a + b, 0);
    const cumUndist = cumUndistY[y] + (y === nO - 1 ? salvageFA - bookFA : 0);
    const equity = capCum + eqSurplus + eqWelfare + cumUndist;
    const ltBal = ltBalY[y];
    return {
      ca, ar, inv, cash, cumS: cumSurplusY[y], faNet: fa, iaNet: iaNet[y], asset,
      cl, ap, wcLoanBal, ltBal, capCum, eqSurplus, eqWelfare, cumUndist, equity,
      liabEq: cl + ltBal + equity,
      debtRatio: (cl + ltBal) / asset, currentRatio: ca / cl, quickRatio: (ca - inv) / cl,
    };
  });
  M.icrY = load.map((l, y) => (intTotalY[y] > 0 ? (profitY[y] + intTotalY[y]) / intTotalY[y] : NaN));
  M.dscrY = load.map((l, y) => {
    const due = debtServiceY[y];
    return due > 0 ? (netProfitY[y] + depTotY[y] + amortY[y] + intTotalY[y]) / due : NaN;
  });

  if (mult.inv == null && mult.opc == null && mult.rev == null) {
    const ks = [0.8, 0.9, 1.0, 1.1, 1.2];
    const sens = f => ks.map(k => {
      const m = computeModel(s, f(k));
      return m.ind.ai.npv;
    });
    M.sens = {
      ks, inv: sens(k => ({ inv: k })), opc: sens(k => ({ opc: k })), rev: sens(k => ({ rev: k })),
    };
  }
  return M;
}

/* ============================ 评价判断 ============================ */
function judge(s, M) {
  const i0 = s.i0;
  const i0Equity = s.i0Equity ?? i0;
  const ptB = s.ptBase;
  const pdB = s.pdBase;
  const paybackItem = (key, label, val, limit) => ({
    key, label, val, unit: '年',
    pass: limit == null ? null : Number.isFinite(val) && val <= limit,
    review: limit == null,
    base: limit == null ? '基准待确认' : '≤ ' + limit + ' 年',
    disp: Number.isFinite(val) ? f2(val) + ' 年' : '计算期内未回收',
  });
  const items = [
    { key: 'npvAi', label: '全部投资净现值 NPV（税后）', short: '全部投资 NPV', val: M.ind.ai.npv, unit: '万元', pass: Number.isFinite(M.ind.ai.npv) && M.ind.ai.npv >= 0, base: '≥ 0', disp: f2(M.ind.ai.npv) },
    { key: 'irrAi', label: '全部投资内部收益率 IRR（税后）', short: '全部投资 IRR', val: M.ind.ai.irr, unit: '', pass: Number.isFinite(M.ind.ai.irr) && M.ind.ai.irr >= i0, review: !Number.isFinite(M.ind.ai.irr), base: '≥ ' + pc(i0, 2), disp: irrDisplay(M.ind.ai.irr, M.ind.ai.irrStatus) },
    paybackItem('ptAi', '全部投资静态回收期（税后）', M.ind.ai.pt, ptB),
    paybackItem('pdAi', '全部投资动态回收期（税后）', M.ind.ai.pd, pdB),
    { key: 'irrEq', label: '资本金内部收益率 IRR（税后）', short: '资本金 IRR', val: M.ind.eq.irr, unit: '', pass: Number.isFinite(M.ind.eq.irr) && M.ind.eq.irr >= i0Equity, review: !Number.isFinite(M.ind.eq.irr), base: '≥ ' + pc(i0Equity, 2), disp: irrDisplay(M.ind.eq.irr, M.ind.eq.irrStatus) },
    { key: 'npvEq', label: '资本金净现值 NPV（税后）', short: '资本金 NPV', val: M.ind.eq.npv, unit: '万元', pass: Number.isFinite(M.ind.eq.npv) && M.ind.eq.npv >= 0, base: '≥ 0', disp: f2(M.ind.eq.npv) },
  ];
  const minCum = Math.min(...M.cumSurplusY);
  items.push({ key: 'fsurv', label: '财务生存能力（累计盈余资金最小值）', short: '累计盈余', val: minCum, unit: '万元', pass: Number.isFinite(minCum) && minCum >= 0, base: '各年累计盈余资金 ≥ 0', disp: f2(minCum) });
  if (M.isCurrent) {
    for (const [key, label, short, ratios, dues] of [
      ['icr', '最低利息备付率 ICR', '最低 ICR', M.icrY, M.intTotalY],
      ['dscr', '最低偿债备付率 DSCR', '最低 DSCR', M.dscrY, M.debtServiceY],
    ]) {
      const applicable = dues.some(v => v > 0);
      const val = applicable ? Math.min(...ratios.filter((v, y) => dues[y] > 0)) : NaN;
      items.push({ key, label, short, val, unit: '', applicable, pass: applicable ? Number.isFinite(val) && val >= 1 : null, base: '≥ 1', disp: applicable ? f2(val) : '不适用' });
    }
  }
  const failed = items.filter(item => item.pass === false && !item.review).length;
  const reviews = items.filter(item => item.review).length;
  const passAll = failed === 0;
  return { items, passAll, failed, reviews };
}

function judgmentLabel(item) {
  if (item.review) return '待复核';
  if (item.pass === null || item.applicable === false) return '不适用';
  return item.pass ? '达标' : '未达标';
}

function verdictOf(J) {
  if (J.failed > 0) {
    return {
      key: 'fail', title: '财务可行性未完全满足', tone: 'warn',
      desc: `${J.failed} 项指标未达到评价基准，建议回到参数页调整售价、成本、负荷或融资结构后重新测算。`,
    };
  }
  if (J.reviews > 0) {
    return {
      key: 'review', title: '基本可行 · 部分基准待复核', tone: 'review',
      desc: `适用指标均未触发否决，但仍有 ${J.reviews} 项缺少评价基准，补全后再形成正式结论。`,
    };
  }
  return {
    key: 'pass', title: '项目财务可行', tone: 'pass',
    desc: '在现有参数与基准假设下，适用评价指标均达到或优于基准，可进入下一步论证。',
  };
}

/* ============================ 参数校验 ============================ */
function validateProject(s) {
  const fail = (key, message) => ({ key, message });
  if (!s || typeof s !== 'object') return fail('projName', '项目数据格式不正确');
  for (const key of ['projName', 'projPlace', 'projIndustry', 'province', 'location', 'industryKey', 'reportOrg', 'reportNo', 'reportDate']) {
    if (typeof s[key] !== 'string' || s[key].length > 4000) return fail(key, '项目文字信息格式不正确或过长');
  }
  if (!s.projName.trim()) return fail('projName', '请填写项目名称');
  if (!RULES.provinces.includes(s.province)) return fail('province', '请选择列表中的省份');
  if (!RULES.industries.some(row => row.key === s.industryKey)) return fail('industryKey', '请选择列表中的行业');
  if (!RULES.locationCategories.some(row => row.key === s.location)) return fail('location', '请选择纳税人所在地');

  for (const [key, max, label] of [['buildYears', 10, '建设期'], ['opYears', 30, '运营期']]) {
    if (!Number.isInteger(s[key]) || s[key] < 1 || s[key] > max) return fail(key, `${label}须为 1–${max} 的整数年`);
  }
  if (!Number.isInteger(s.repayYears) || s.repayYears < 1 || s.repayYears > s.opYears) {
    return fail('repayYears', '借款偿还年限须为整数，且在 1 年至运营期之间');
  }

  const numericKeys = Object.keys(LABELS).filter(key => !['ptBase', 'pdBase'].includes(key));
  for (const key of numericKeys) {
    if (!Number.isFinite(s[key]) || s[key] < 0) return fail(key, `${LABELS[key]}须填写非负数值，不能留空`);
  }
  for (const key of ['depYears', 'landDepYears', 'patentAmortYears', 'startupAmortYears', 'designQty']) {
    if (s[key] <= 0) return fail(key, `${LABELS[key]}须大于 0`);
  }
  if (s.dAr <= 0 || s.dMat <= 0 || s.dFuel <= 0 || s.dWip <= 0 || s.dFg <= 0 || s.dCash <= 0 || s.dAp <= 0) {
    return fail('dAr', '流动资金周转天数须大于 0 天');
  }
  if (!Number.isInteger(s.staff) || s.staff < 0) return fail('staff', '员工人数须为非负整数');
  for (const key of ['freightRate', 'salvageRate', 'vatRate', 'cityTax', 'eduTax', 'wcLoanRatio', 'incomeTax', 'surplusR', 'welfareR']) {
    if (s[key] > 1) return fail(key, `${LABELS[key]}须在 0% 至 100% 之间`);
  }
  if (s.instRate > 1 || s.repairRate > 1 || s.otherRate > 1) return fail('instRate', '安装费率、修理费率与其他费用费率须在 0% 至 100% 之间');
  if (s.basicRsv > 1 || s.priceRsv > 1) return fail('basicRsv', '预备费率须在 0% 至 100% 之间');
  if (s.surplusR + s.welfareR > 1) return fail('welfareR', '盈余公积和公益金比例合计不能超过 100%');
  for (const key of ['i0', 'i0Pre', 'i0Equity']) {
    if (!(key !== 'i0' && s[key] == null) && (!Number.isFinite(s[key]) || s[key] <= -1)) {
      return fail(key, '基准收益率须为大于 −100% 的有效数值');
    }
  }
  for (const key of ['ptBase', 'pdBase']) {
    if (s[key] != null && (!Number.isFinite(s[key]) || s[key] <= 0)) return fail(key, `${LABELS[key]}须大于 0，或留空待复核`);
  }
  for (const [key, count] of [['load', s.opYears], ['incomeTaxRates', s.opYears], ['invSplit', s.buildYears], ['loanRatio', s.buildYears]]) {
    if (!Array.isArray(s[key]) || s[key].length !== count) {
      return fail(key, `分年参数数量与计算期不一致，请检查${key === 'load' ? '生产负荷' : key === 'incomeTaxRates' ? '所得税率' : '建设期分配'}`);
    }
    for (let i = 0; i < count; i++) {
      const v = s[key][i];
      if (key === 'incomeTaxRates' && v == null) continue;
      const upper = key === 'load' || key === 'loanRatio' || key === 'incomeTaxRates' ? 1 : null;
      if (!Number.isFinite(v) || v < 0 || (upper != null && v > upper)) {
        return fail(`${key}.${i}`, '请填写有效的分年参数：负荷、借款比例和税率须在 0% 至 100% 之间，其余分年参数须非负');
      }
    }
  }
  if (!(s.invSplit.reduce((a, b) => a + b, 0) > 0)) return fail('invSplit.0', '各年建设投资分配合计须大于 0');
  if (!Array.isArray(s.engItems) || !s.engItems.length || s.engItems.length > 200) return fail('engItems', '工程明细须包含 1–200 项');
  for (let i = 0; i < s.engItems.length; i++) {
    const item = s.engItems[i];
    if (!item || typeof item.name !== 'string' || item.name.length > 300) return fail('engItems', `第 ${i + 1} 项工程名称无效`);
    for (const key of ['qty', 'price', 'equip']) {
      if (!Number.isFinite(item[key]) || item[key] < 0) return fail(`engItems.${i}.${key}`, `第 ${i + 1} 项工程的工程量、单价和设备费须填写非负数值`);
    }
  }
  if (!s.engItems.some(it => it.qty * it.price > 0 || it.equip > 0) && s.landFee + s.startupFee + s.patentFee <= 0) {
    return fail('engItems', '请填写至少一项大于 0 的建设投资');
  }
  const allowed = {
    caliber: ['current', 'legacy'], repayMethod: ['equalPrincipal', 'equalInstallment'],
    buildIntMode: ['half', 'full'], vatMethod: ['general', 'simple'],
    policyProfile: ['none'], taxLossMode: ['none', 'fiveYears'], cashFlowTiming: ['opening', 'yearEnd'],
  };
  for (const [key, options] of Object.entries(allowed)) {
    if (!options.includes(s[key])) return fail(key, '请选择有效的计算或案例选项');
  }
  return null;
}

const projectIssue = validateProject;

/* ============================ 复核提示 ============================ */
function reviewChecks(s) {
  const checks = [];
  const industry = RULES.industries.find(i => i.key === s.industryKey);
  const location = RULES.locationCategories.find(l => l.key === s.location);
  const inSet = (v, arr) => arr.some(x => Math.abs(v - x) < 1e-9);

  const simpleVat = s.caliber !== 'legacy' && s.vatMethod === 'simple';
  const vatOk = inSet(s.vatRate, simpleVat ? [0.03] : RULES.vatAllowed);
  const vatHint = !simpleVat && industry && industry.vatRate != null && Math.abs(s.vatRate - industry.vatRate) > 1e-9;
  checks.push({
    group: '税费', label: simpleVat ? '增值税征收率' : '增值税税率', value: pct(s.vatRate, 0),
    status: vatOk ? (vatHint ? 'info' : 'ok') : 'warn',
    note: simpleVat ? '请确认项目是否适用简易计税及 3% 征收率。' : vatOk ? (vatHint ? `本行业通常适用 ${pct(industry.vatRate, 0)}，请按货物与服务拆分核对。` : '与一般计税货物销售适用税率一致。') : '一般计税税率通常为 13% / 9% / 6%，请按业务类别核对。',
  });
  const cityOk = location && Math.abs(s.cityTax - location.cityTax) < 1e-9;
  checks.push({
    group: '税费', label: '城市维护建设税率', value: pct(s.cityTax, 0),
    status: cityOk ? 'ok' : 'warn',
    note: location ? `纳税人所在地为“${location.name}”，适用 ${pct(location.cityTax, 0)}。` : '请按所在地确定适用档次。',
  });
  const eduOk = Math.abs(s.eduTax - 0.05) < 1e-9;
  checks.push({
    group: '税费', label: '教育费附加及地方教育附加', value: pct(s.eduTax, 0),
    status: eduOk ? 'ok' : 'warn',
    note: eduOk ? '教育费附加 3% + 地方教育附加 2%。' : '通常合计为 5%（教育费附加 3% + 地方教育附加 2%）。',
  });
  const taxOk = inSet(s.incomeTax, RULES.incomeTaxAllowed);
  checks.push({
    group: '税费', label: '企业所得税率', value: pct(s.incomeTax, 0),
    status: taxOk ? 'ok' : 'warn',
    note: taxOk ? '与法定税率或常见优惠税率一致。' : '通常为 25%，高新技术企业等可能适用 15%。',
  });
  const minCap = Math.min(...s.loanRatio.map(r => 1 - (+r || 0)));
  const minCapOk = industry && minCap >= industry.minCapital - 1e-9;
  checks.push({
    group: '融资', label: '最低资本金比例', value: pct(minCap, 0),
    status: minCapOk ? 'ok' : 'warn',
    note: industry ? `${industry.name}参考最低 ${pct(industry.minCapital, 0)}，最终以国发〔2019〕26号及项目类别为准。` : '请按行业规定复核。',
  });
  const benchOk = industry && s.i0 >= industry.i0Range[0] - 1e-9 && s.i0 <= industry.i0Range[1] + 1e-9;
  checks.push({
    group: '基准', label: '财务基准收益率', value: pct(s.i0, 2),
    status: benchOk ? 'ok' : 'warn',
    note: industry ? `${industry.name}参考区间 ${pct(industry.i0Range[0], 0)}–${pct(industry.i0Range[1], 0)}；应结合资金成本与风险确定。` : '请保留取值依据。',
  });
  const depOk = industry && s.depYears >= industry.depRange[0] && s.depYears <= industry.depRange[1];
  checks.push({
    group: '方法', label: '固定资产折旧年限', value: `${s.depYears} 年`,
    status: depOk ? 'ok' : 'info',
    note: industry ? `${industry.name}参考区间 ${industry.depRange[0]}–${industry.depRange[1]} 年，应按房屋建筑物与设备类别分别复核。` : '请按资产类别复核。',
  });
  checks.push({
    group: '方法', label: '建设期利息计息方式', value: OPTION_LABELS.buildIntMode[s.buildIntMode],
    status: s.buildIntMode === 'half' ? 'ok' : 'info',
    note: s.buildIntMode === 'half' ? '当年借款按半年计息，符合现行评价惯例。' : '全年计息用于对照原表口径，正式报批建议按半年计息。',
  });
  checks.push({
    group: '方法', label: '计算口径', value: OPTION_LABELS.caliber[s.caliber],
    status: s.caliber === 'legacy' ? 'info' : 'ok',
    note: s.caliber === 'legacy' ? '用于复现历史表格口径，不建议作为正式报批依据。' : '融资前剔除建设期利息；资本金现金流计入全部利息与流动资金本金偿还。',
  });
  const metaOk = s.reportOrg && s.reportOrg !== '—' && s.reportNo && s.reportNo !== '—';
  checks.push({
    group: '报告', label: '报告编号与编制单位', value: `${s.reportOrg || '—'} / ${s.reportNo || '—'}`,
    status: metaOk ? 'ok' : 'info',
    note: metaOk ? '正式出具前请再次确认报告编号与编制单位。' : '正式出具报告前，建议补充编制单位与报告编号。',
  });
  return checks;
}

/* ============================ 导出辅助 ============================ */
function timelineLabels(s) {
  const labels = [];
  const total = s.buildYears + s.opYears;
  for (let t = 1; t <= total; t++) labels.push(String(t));
  return labels;
}

function yearLabels(s) {
  const labels = [];
  for (let t = 0; t <= s.buildYears + s.opYears; t++) {
    labels.push(t === 0 ? '建设起点' : `第 ${t} 年`);
  }
  return labels;
}

const ENGINE = {
  DEFAULTS, CASE_PRESETS, RULES, LABELS, OPTION_LABELS,
  fmt, fmtInt, pct, f2, pc, npv, irrResult, irrDisplay, calculateIncomeTax, payback,
  normalizeState, cloneState, computeModel, judge, judgmentLabel, verdictOf, projectIssue, validateProject,
  reviewChecks, yearLabels, timelineLabels,
};

if (typeof window !== 'undefined') window.HC_ENGINE = ENGINE;
if (typeof module !== 'undefined' && module.exports) module.exports = ENGINE;
