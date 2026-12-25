/**
 * 外部搜尋的唯一出口規則，新舊月報、季報及季報追問共用。
 * 只容許公開股票或基金的代號及名稱；不得帶出金額、數量、成本、帳戶、交易、完整持倉清單及私人備註。
 */
const MAX_SEARCH_SYMBOLS = 8;
const PUBLIC_TICKER = /^[A-Z0-9][A-Z0-9.\-^=]{0,14}$/i;

const ACCOUNTS = '富途|盈透|券商|證券行|銀行戶|帳戶|戶口|賬戶|账户|Futu|Interactive\\s*Brokers|(?<![A-Z])IBK?R?(?![A-Z])|account';
const UNITS = '股|手|份|個|粒|枚|蚊|元|圓|円|港幣|港元|美元|美金|日圓|日元|人民幣|萬|千|百|億|成|倍|shares?|units?|lots?|coins?|dollars?|HKD|USD|JPY|CNY|RMB|[%％]';
const CHINESE_NUMBER = '[零一二兩三四五六七八九十廿卅百千萬億半幾]';
/** 自訂名稱內出現以下字眼，即可能混有私人資料。 */
const PRIVATE_NAME = new RegExp(`${ACCOUNTS}|[$¥€£]|\\d[\\d,.]*\\s*(?:${UNITS})|成本|備註|备注|買入|沽|持有|入金|提款|私人|留俾|留給`, 'i');
/** 問題內出現以下字眼的分句整句略去，不作局部遮蓋。 */
const PRIVATE_CLAUSE = new RegExp([
  ACCOUNTS, '[$¥€£@]', 'https?:', `\\d[\\d,.]*\\s*(?:${UNITS})`, `${CHINESE_NUMBER}+\\s*(?:${UNITS})`, '[一二兩三四五六七八九十幾][百千萬億]',
  '持有|持倉量|買咗|買了|買入|買過|賣咗|賣出|賣了|沽咗|沽出|沽了|加倉|減倉|建倉|清倉|入金|出金|提款|轉帳|存入',
  '佔(?:我|組合|倉|咗|了)|一半|大半|重倉|成本|平均價|股數|注碼|本金|身家|積蓄|結餘|餘額|人工|薪金|賺咗|蝕咗|賺了|虧了|備註|密碼',
  '\\b(?:bought|sold|hold(?:ing)?s?|own|cost basis|average cost|quantity|balance|deposit|withdraw\\w*|salary|mortgage|my)\\b',
  '(?:我|本人|自己|屋企|家人|老婆|老公|太太|丈夫).*(?:現金|市值|總值|淨資產|數量|借貸|貸款|按揭|欠|負債|儲蓄|收入|退休|買樓|結婚)',
].join('|'), 'i');
/** 年份、季度及常見公開名稱內的數字，不屬私人金額。 */
const PUBLIC_NUMBERS = /(?:19|20)\d{2}\s*(?:年|財年|財政年度|Q[1-4]|H[12])?|第?\s*[1-4一二三四]\s*季度?|\bQ[1-4]\b|\bH[12]\b|(?<!\d)(?:1[0-2]|[1-9])\s*月(?:份)?|\b(?:10-[KQ]|8-K|20-F|6-K)\b|S&P\s*500|標普\s*500|標準普爾\s*500|(?:納指|Nasdaq|納斯達克)[-\s]*100|(?:日經|Nikkei)\s*225|Russell\s*2000|羅素\s*2000|滬深\s*300|\b(?:2|5|10|20|30)\s*年期/gi;

interface Listed { symbol?: string; ticker?: string; name?: string; assetType: string; quantity?: number; currentPrice?: number; marketValueHKD?: number }
export interface SearchSecurity { symbol: string; name: string; assetType: string }

const symbolOf = (asset: Listed) => (asset.symbol ?? asset.ticker ?? '').trim();
const isSecurity = (asset: Listed) => asset.assetType === 'stock' || asset.assetType === 'etf';
const keyOf = (asset: Listed) => `${isSecurity(asset) ? 'security' : asset.assetType}|${(symbolOf(asset) || asset.name || '').toUpperCase()}`;
const isPublicSecurity = (asset: Listed) => isSecurity(asset) && PUBLIC_TICKER.test(symbolOf(asset));
/** 名稱混有私人資料時只送代號。 */
const publicName = (asset: Listed) => {
  const name = (asset.name ?? '').replace(/\s+/g, ' ').trim();
  return name.length <= 80 && !PRIVATE_NAME.test(name) ? name : '';
};

/** 只由本檔案登記，令已挑選的對象不會被重複削減，外來資料亦不能冒充。 */
const approved = new WeakSet<object>();

/**
 * 從持倉挑選可交給外部搜尋的證券。輸入須已由重要至次要排列。
 * 上限為八項、全部持倉項數一半及公開證券四分之三中的最低者，因此必定不是完整清單；只有一隻時不送。
 * 輸出按代號排列，不附任何比重次序。
 */
export function selectSearchSecurities(assets: Listed[]): SearchSecurity[] {
  if (assets.length > 0 && assets.every((asset) => approved.has(asset))) {
    return (assets as SearchSecurity[]).filter((asset) => asset.symbol);
  }
  const byKey = new Map<string, Listed>();
  for (const asset of assets) if (!byKey.has(keyOf(asset))) byKey.set(keyOf(asset), asset);
  const distinct = [...byKey.values()];
  const securities = distinct.filter(isPublicSecurity);
  const limit = Math.min(MAX_SEARCH_SYMBOLS, Math.floor(distinct.length / 2), Math.floor((securities.length * 3) / 4));
  return securities.slice(0, limit)
    .map((asset) => ({ symbol: symbolOf(asset).toUpperCase(), name: publicName(asset), assetType: asset.assetType }))
    .sort((left, right) => (left.symbol < right.symbol ? -1 : 1));
}

/** 使用者在問題內親自指明的公開證券；仍受數目上限及名稱檢查約束。 */
export function listPublicSecurities(assets: Listed[]): SearchSecurity[] {
  const unique = new Map(assets.filter(isPublicSecurity).map((asset) => [symbolOf(asset).toUpperCase(), asset]));
  return [...unique.entries()].slice(0, MAX_SEARCH_SYMBOLS)
    .map(([symbol, asset]) => ({ symbol, name: publicName(asset), assetType: asset.assetType }))
    .sort((left, right) => (left.symbol < right.symbol ? -1 : 1));
}

/** 登記已挑選的對象，供下游直接採用。 */
export function approveSearchTargets<Target extends object>(targets: Target[]): Target[] {
  targets.forEach((target) => approved.add(target));
  return targets;
}

export const describeSecurities = (securities: SearchSecurity[]) =>
  securities.map((entry) => (entry.name ? `${entry.symbol} (${entry.name})` : entry.symbol)).join('、');

/** 逐個分句檢查；凡涉及個人金額、數量、帳戶、成本或交易者整句略去。 */
export function sanitizeSearchQuestion(question: string, tickers: string[] = []): string {
  const names = [...new Set(tickers.map((ticker) => ticker.trim()).filter(Boolean))].sort((left, right) => right.length - left.length);
  const escaped = names.map((ticker) => ticker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const tickerPattern = escaped.length ? new RegExp(`(?<![A-Z0-9.])(?:${escaped.join('|')})(?![A-Z0-9])`, 'gi') : null;
  // 全形數字先轉為半形，千位分隔號先行移除，避免金額被拆成多個分句。
  const text = question.normalize('NFKC').replace(/(\d),(?=\d{3})/g, '$1');
  const kept = (text.match(/[^。!?;,、\n]+[。!?;,、\n]*/g) ?? []).filter((clause) => {
    const withoutTickers = tickerPattern ? clause.replace(tickerPattern, ' ') : clause;
    const remaining = withoutTickers.replace(PUBLIC_NUMBERS, ' ');
    return !PRIVATE_CLAUSE.test(remaining) && !/\d/.test(remaining);
  });
  return kept.join('').replace(/[,、;\s]+$/, '').trim().slice(0, 200);
}

/** 季報內文只取公開的季度名稱，其餘一律不送。 */
export const publicReportPeriod = (context: string | undefined): string =>
  /^季度報告：\s*(20\d{2}\s*年\s*(?:Q[1-4]|第?[一二三四1-4]季度?))\s*$/m.exec(context ?? '')?.[1] ?? '';
