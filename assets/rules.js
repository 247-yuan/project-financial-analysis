'use strict';
/* =========================================================================
   衡策 · 项目财务评估
   参数、案例与评价规则数据（独立于计算引擎）
   ========================================================================= */

const DEFAULTS = {
  projName: '某新建生产项目',
  projPlace: '—',
  projIndustry: '制造业',
  reportOrg: '—',
  reportNo: '—',
  reportDate: '',
  province: '北京市',
  location: 'urban',
  industryKey: 'manufacturing',
  policyProfile: 'none',
  caseSource: '',
  buildYears: 2,
  opYears: 4,
  load: [0.6, 0.8, 1, 1],
  /* 建设投资 */
  instRate: 0.10, freightRate: 0.05, basicRsv: 0.10, priceRsv: 0.10,
  engItems: [
    { name: '主要项目', qty: 2000, price: 5000, equip: 500 },
    { name: '辅助项目', qty: 2000, price: 5000, equip: 200 },
    { name: '公共工程', qty: 1000, price: 5000, equip: 100 },
    { name: '环境工程', qty: 1000, price: 5000, equip: 50 },
  ],
  landFee: 2000, startupFee: 800, patentFee: 1000,
  /* 资金筹措 */
  ltRate: 0.05, invSplit: [0.5, 0.5], loanRatio: [0.5, 0.5], repayYears: 4,
  repayMethod: 'equalPrincipal',
  buildIntMode: 'half',
  /* 折旧摊销 */
  depYears: 10, salvageRate: 0.10, assetRecoveryRatio: 1,
  landDepYears: 10, patentAmortYears: 4, startupAmortYears: 4,
  /* 经营成本 */
  designQty: 100, unitMat: 60, unitFuel: 3, staff: 100, wage: 10,
  repairRate: 0.20, otherRate: 0.05,
  /* 收入与税金 */
  price: 140, vatMethod: 'general', vatRate: 0.13,
  matVatRate: null, fuelVatRate: null, cityTax: 0.07, eduTax: 0.05,
  /* 流动资金 */
  dAr: 30, dMat: 30, dFuel: 30, dWip: 20, dFg: 20, dCash: 30, dAp: 60,
  wcLoanRate: 0.04, wcLoanRatio: 0.50,
  /* 利润分配 */
  incomeTax: 0.25, incomeTaxRates: [], taxLossMode: 'none',
  surplusR: 0.10, welfareR: 0.10,
  /* 评价口径 */
  caliber: 'current', cashFlowTiming: 'opening',
  i0: 0.10, i0Pre: null, i0Equity: null, ptBase: 4.5, pdBase: 5.0,
};

const clonePlain = value => JSON.parse(JSON.stringify(value));

const CASE_PRESETS = {
  baseline: {
    label: '基准案例 · 新建生产项目',
    tag: '基准',
    description: '2 年建设、4 年运营的制造业教学案例，适合作为首次体验的起点。',
    data: {},
  },
  lowload: {
    label: '低负荷案例 · 达产 70%',
    tag: '压力测试',
    description: '投产负荷降至 70%、含税售价 120 万元/吨，用于观察需求不足时的表现。',
    data: { load: [0.3, 0.5, 0.7, 0.7], price: 120 },
  },
  highdebt: {
    label: '高杠杆案例 · 借款比例 80%',
    tag: '压力测试',
    description: '建设期借款比例与流动资金借款比例同时提高到 80%，偿债压力更集中。',
    data: { loanRatio: [0.8, 0.8], wcLoanRatio: 0.8 },
  },
  waterPlant: {
    label: '县级供水厂 · 公开案例映射',
    tag: '真实映射',
    description: '依据公开专项债案例整理的 20 年运营供水项目，展示长周期参数的录入方式。',
    data: {
      projName: '某县某镇第三供水厂建设工程',
      projPlace: '四川省某县某镇',
      projIndustry: '市政公用',
      reportOrg: '公开案例整理',
      reportNo: 'CASE-WATER-2023',
      reportDate: '2023-02-14',
      province: '四川省',
      location: 'county',
      industryKey: 'utility',
      caseSource: '公开专项债案例（2023年）参数映射，部分税率与运营参数为测算假设。',
      buildYears: 2,
      opYears: 20,
      load: Array(20).fill(0.7184),
      instRate: 0,
      freightRate: 0,
      basicRsv: 0.10,
      priceRsv: 0,
      engItems: [{ name: '供水工程', qty: 87843.5, price: 1000, equip: 0 }],
      landFee: 2093.99,
      startupFee: 0,
      patentFee: 0,
      ltRate: 0.0282,
      invSplit: [0.75, 0.25],
      loanRatio: [0.7823, 0.7823],
      repayYears: 20,
      repayMethod: 'equalPrincipal',
      buildIntMode: 'half',
      depYears: 20,
      salvageRate: 0.04,
      assetRecoveryRatio: 1,
      landDepYears: 20,
      patentAmortYears: 20,
      startupAmortYears: 20,
      designQty: 10950000,
      unitMat: 0.000008263,
      unitFuel: 0.000056951,
      staff: 166,
      wage: 5.9537,
      repairRate: 0.20,
      otherRate: 0.0218,
      price: 0.00031,
      vatMethod: 'simple',
      vatRate: 0.03,
      matVatRate: null,
      fuelVatRate: null,
      cityTax: 0.05,
      eduTax: 0.05,
      dAr: 30, dMat: 30, dFuel: 30, dWip: 20, dFg: 20, dCash: 30, dAp: 60,
      wcLoanRate: 0.04,
      wcLoanRatio: 0,
      incomeTax: 0.25,
      incomeTaxRates: Array(20).fill(null),
      taxLossMode: 'none',
      surplusR: 0.10,
      welfareR: 0.10,
      caliber: 'current',
      cashFlowTiming: 'opening',
      i0: 0.06,
      i0Pre: null,
      i0Equity: null,
      ptBase: 10,
      pdBase: 12,
    },
  },
};

const RULES = {
  version: '2026.11',
  locationCategories: [
    { key: 'urban', name: '市区', cityTax: 0.07 },
    { key: 'county', name: '县城 / 镇', cityTax: 0.05 },
    { key: 'other', name: '其他', cityTax: 0.01 },
  ],
  provinces: [
    '北京市', '天津市', '河北省', '山西省', '内蒙古自治区', '辽宁省', '吉林省', '黑龙江省',
    '上海市', '江苏省', '浙江省', '安徽省', '福建省', '江西省', '山东省', '河南省',
    '湖北省', '湖南省', '广东省', '广西壮族自治区', '海南省', '重庆市', '四川省', '贵州省',
    '云南省', '西藏自治区', '陕西省', '甘肃省', '青海省', '宁夏回族自治区', '新疆维吾尔自治区',
  ],
  industries: [
    { key: 'manufacturing', name: '制造业', i0Range: [0.08, 0.12], minCapital: 0.20, vatRate: 0.13, depRange: [5, 20] },
    { key: 'construction', name: '建筑业', i0Range: [0.08, 0.12], minCapital: 0.20, vatRate: 0.09, depRange: [5, 30] },
    { key: 'transport', name: '交通运输', i0Range: [0.06, 0.10], minCapital: 0.20, vatRate: 0.09, depRange: [10, 30] },
    { key: 'aviation', name: '机场', i0Range: [0.06, 0.10], minCapital: 0.25, vatRate: 0.09, depRange: [10, 30] },
    { key: 'port', name: '港口 / 航运', i0Range: [0.06, 0.10], minCapital: 0.20, vatRate: 0.09, depRange: [10, 30] },
    { key: 'utility', name: '市政公用', i0Range: [0.06, 0.10], minCapital: 0.20, vatRate: 0.09, depRange: [10, 30] },
    { key: 'water', name: '水利', i0Range: [0.06, 0.08], minCapital: 0.20, vatRate: 0.09, depRange: [10, 30] },
    { key: 'energy', name: '能源电力', i0Range: [0.08, 0.12], minCapital: 0.20, vatRate: 0.13, depRange: [10, 30] },
    { key: 'realestate', name: '房地产开发', i0Range: [0.08, 0.12], minCapital: 0.20, vatRate: 0.09, depRange: [20, 30] },
    { key: 'services', name: '服务业', i0Range: [0.08, 0.12], minCapital: 0.20, vatRate: 0.06, depRange: [5, 20] },
    { key: 'other', name: '其他', i0Range: [0.08, 0.12], minCapital: 0.20, vatRate: null, depRange: [5, 30] },
  ],
  vatAllowed: [0.13, 0.09, 0.06],
  incomeTaxAllowed: [0.25, 0.20, 0.15, 0.10],
  basisDocs: [
    { name: '建设项目经济评价方法与参数（第三版）', no: '发改投资〔2006〕1325号', scope: '财务评价方法、报表体系与指标口径' },
    { name: '中华人民共和国增值税法', no: '2026 年 1 月 1 日起施行', scope: '增值税计税方式、适用税率及留抵' },
    { name: '中华人民共和国城市维护建设税法', no: '2021 年 9 月 1 日施行', scope: '城建税 7% / 5% / 1%' },
    { name: '征收教育费附加的暂行规定', no: '国务院令第 448 号', scope: '教育费附加 3%' },
    { name: '关于统一地方教育附加政策有关问题的通知', no: '财综〔2010〕98 号', scope: '地方教育附加 2%' },
    { name: '中华人民共和国企业所得税法', no: '主席令第 63 号（2018 年修正）', scope: '企业所得税' },
    { name: '中华人民共和国企业所得税法实施条例', no: '国务院令第 512 号', scope: '固定资产最低折旧年限' },
    { name: '关于加强固定资产投资项目资本金管理的通知', no: '国发〔2019〕26 号', scope: '项目最低资本金比例' },
  ],
  disclaimer: '本工具用于课程教学、项目测算与沟通讨论，不构成审计、评估或投资决策意见。正式报批前，请以现行法律法规、行业标准和主管机构要求复核全部参数与结论。',
};

if (typeof window !== 'undefined') {
  window.PFE_DATA = { DEFAULTS, CASE_PRESETS, RULES };
}
