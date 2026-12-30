// Port of src/app/nasdaqCatalog.js; preserve candidate order for ranking ties.
export const NASDAQ_INDEX = Object.freeze({
  key: 'nasdaq100',
  name: '纳斯达克100'
});

export const NASDAQ_ETFS = Object.freeze([
  { code: '159513', name: '大成纳斯达克100ETF(QDII)', index_key: 'nasdaq100' },
  { code: '159509', name: '景顺长城纳斯达克科技ETF(QDII)', index_key: 'nasdaq100' },
  { code: '159941', name: '广发纳斯达克100ETF', index_key: 'nasdaq100' },
  { code: '513100', name: '国泰纳斯达克100ETF', index_key: 'nasdaq100' },
  { code: '159696', name: '易方达纳斯达克100ETF(QDI)', index_key: 'nasdaq100' },
  { code: '159632', name: '华安纳斯达克100ETF(QDII)', index_key: 'nasdaq100' },
  { code: '513390', name: '博时纳斯达克100ETF(QDII)', index_key: 'nasdaq100' },
  { code: '513300', name: '华夏纳斯达克100ETF(QDII)', index_key: 'nasdaq100' },
  { code: '159501', name: '嘉实纳斯达克100ETF(QDII)', index_key: 'nasdaq100' },
  { code: '513870', name: '富国纳斯达克100ETF(QDII)', index_key: 'nasdaq100' },
  { code: '159660', name: '汇添富纳斯达克100ETF', index_key: 'nasdaq100' },
  { code: '513110', name: '华泰柏瑞纳斯达克100ETF(QDII)', index_key: 'nasdaq100' },
  { code: '159659', name: '招商纳斯达克100ETF(QDII)', index_key: 'nasdaq100' }
]);

export const SP500_ETFS = Object.freeze([
  { code: '513500', name: '博时标普500ETF(QDII)', index_key: 'sp500' },
  { code: '513650', name: '南方标普500ETF(QDII)', index_key: 'sp500' },
  { code: '159612', name: '国泰标普500ETF(QDII)', index_key: 'sp500' },
  { code: '159655', name: '华夏标普500ETF(QDII)', index_key: 'sp500' }
]);

export const US50_ETFS = Object.freeze([
  { code: '159577', name: '汇添富美国50ETF(QDII)', index_key: 'us50' },
  { code: '513850', name: '易方达美国50ETF(QDII)', index_key: 'us50' }
]);

export const SWITCH_STRATEGY_ETFS = Object.freeze([
  ...NASDAQ_ETFS,
  ...SP500_ETFS,
  ...US50_ETFS
]);

