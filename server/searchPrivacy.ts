import { listedSymbol, toQuoteSymbol, verifiedPublicCode, type ListedAsset } from './publicListing.js';

/**
 * 外部搜尋的唯一出口規則，新舊月報、季報及季報追問共用。
 * 只送出已核實的公開股票或基金代號及固定的公開主題；
 * 名稱、金額、數量、成本、帳戶、交易、完整持倉清單、私人備註及使用者原句一律不送。
 */
const MAX_SEARCH_SYMBOLS = 8;

export interface SearchSecurity { symbol: string; assetType: string }

/** 一至四隻的上限依次為零、一、一、二；只計去重後已核實的公開證券，其他資產不會提高上限。 */
export const searchLimit = (verifiedCount: number) => Math.min(MAX_SEARCH_SYMBOLS, Math.floor(verifiedCount / 2));

/** 只由本檔案登記，令已挑選的對象不會被重複削減，外來資料亦不能冒充。 */
const approved = new WeakSet<object>();

/** 去重後按代號排列；不依賴市值、輸入次序或上游排序。listings 為伺服器另行讀取的報價來源。 */
function verifiedSecurities(assets: ListedAsset[], listings: ListedAsset[]) {
  const evidence = new Map<string, string>();
  for (const listing of listings) {
    const code = verifiedPublicCode(listing);
    if (code) evidence.set(code, code);
  }
  const unique = new Map<string, SearchSecurity & { aliases: Set<string> }>();
  for (const asset of assets) {
    if (asset.assetType !== 'stock' && asset.assetType !== 'etf') continue;
    const symbol = listedSymbol(asset);
    const code = verifiedPublicCode(asset) ?? evidence.get(toQuoteSymbol({ ticker: symbol, assetType: asset.assetType, currency: asset.currency }));
    if (!code) continue;
    const entry = unique.get(code) ?? { symbol: code, assetType: asset.assetType, aliases: new Set([code]) };
    // 同一證券在不同帳戶登記為股票及基金時，類別亦不受次序影響。
    if (asset.assetType === 'etf') entry.assetType = 'etf';
    entry.aliases.add(symbol.toUpperCase());
    unique.set(code, entry);
  }
  return [...unique.values()].sort((left, right) => (left.symbol < right.symbol ? -1 : 1));
}

const publicOnly = ({ symbol, assetType }: SearchSecurity): SearchSecurity => ({ symbol, assetType });

/** 從持倉挑選可交給外部搜尋的證券。沒有核實證據，或只有一隻時，結果為空，即只查大市。 */
export function selectSearchSecurities(assets: ListedAsset[], listings: ListedAsset[] = []): SearchSecurity[] {
  if (assets.length > 0 && assets.every((asset) => approved.has(asset))) {
    return assets.map((asset) => ({ symbol: listedSymbol(asset), assetType: asset.assetType })).filter((asset) => asset.symbol);
  }
  const verified = verifiedSecurities(assets, listings);
  return verified.slice(0, searchLimit(verified.length)).map(publicOnly);
}

/** 登記已挑選的對象，供下游直接採用。 */
export function approveSearchTargets<Target extends object>(targets: Target[]): Target[] {
  targets.forEach((target) => approved.add(target));
  return targets;
}

export const describeSecurities = (securities: SearchSecurity[]) => securities.map((entry) => entry.symbol).join('、');

/** 固定的公開主題。只有右方文字會送出，左方只用來辨認使用者想問甚麼。 */
const TOPICS: Array<[RegExp, string]> = [
  [/業績|財報|盈利|盈測|營收|收入增長|毛利|指引|earnings|revenue|\bEPS\b|guidance|10-[KQ]/i, '最新季度或年度業績、收入、盈利及管理層指引'],
  [/估值|市盈率|市帳率|目標價|valuation|\bP\/?E\b/i, '估值水平及市場預期'],
  [/派息|股息|分紅|dividend/i, '股息及派息政策'],
  [/回購|buy\s?back/i, '股份回購'],
  [/減息|加息|利率|議息|聯儲局|美聯儲|央行|\bFed\b|FOMC|interest rate/i, '利率及中央銀行政策'],
  [/通脹|通縮|物價|\bCPI\b|\bPCE\b|inflation/i, '通脹數據'],
  [/就業|非農|失業|payroll|unemployment/i, '就業數據'],
  [/債息|國債|孳息|債券|債市|treasury|bond|yield/i, '債息及債券市場'],
  [/美元|日圓|日元|人民幣匯|匯率|外匯|\bDXY\b/i, '美元及主要貨幣匯率'],
  [/加密|比特幣|以太|穩定幣|crypto|bitcoin|\bBTC\b|\bETH\b/i, '加密貨幣市場'],
  [/黃金|金價|\bgold\b/i, '黃金價格'],
  [/油價|原油|石油|\boil\b/i, '原油及能源價格'],
  [/關稅|貿易戰|出口管制|制裁|tariff/i, '貿易、關稅及出口管制政策'],
  [/監管|反壟斷|regulat|antitrust/i, '監管政策'],
  [/大選|選舉|election/i, '選舉及政策變化'],
  [/地緣|戰爭|衝突升級|geopolit/i, '地緣政治風險'],
  [/衰退|經濟增長|經濟數據|\bGDP\b|recession/i, '經濟增長及衰退風險'],
  [/波動|避險|風險偏好|回調|股災|\bVIX\b|risk-o(?:n|ff)/i, '市場波動及風險情緒'],
  [/半導體|晶片|芯片|semiconductor/i, '半導體行業'],
  [/人工智能|人工智慧|生成式|\bAI\b/i, '人工智能行業'],
  [/雲端|雲計算|cloud/i, '雲端運算行業'],
  [/電動車|新能源車|\bEVs?\b/i, '電動車行業'],
  [/銀行股|銀行業|金融股|內銀/i, '銀行及金融行業'],
  [/醫藥股|生物科技|醫療股|biotech|healthcare/i, '醫療及生物科技行業'],
  [/地產股|房託|房地產信託|\bREITs?\b/i, '房地產及房託行業'],
  [/美股|納指|標普|道指|S&P|Nasdaq/i, '美國股市'],
  [/港股|恒指|恆指|恒生|恆生/i, '香港股市'],
  [/日股|日經|東證|Nikkei/i, '日本股市'],
  [/A股|滬深|內地股市/i, '中國內地股市'],
  [/新聞|消息|近況|最新動態|\bnews\b/i, '近期重大公開消息'],
];
export const GENERAL_TOPIC = '整體市場背景';

/** 把問題歸入固定的公開主題；不能可靠抽取時退回一般市場背景，不會沿用使用者的任何字句。 */
export function publicSearchTopics(question: string | undefined): string[] {
  const text = (question ?? '').normalize('NFKC');
  const topics = TOPICS.filter(([pattern]) => pattern.test(text)).map(([, topic]) => topic);
  return topics.length ? topics : [GENERAL_TOPIC];
}

const QUARTERS: Record<string, string> = { 一: '1', 二: '2', 三: '3', 四: '4' };

/** 只抽取「某年某季」並重新寫成固定格式，例如 2026年Q3；季報內文及其他數字一律不送。 */
export function publicQuarter(text: string | undefined): string {
  const match = /(?<!\d)(20\d{2})\s*年?\s*(?:Q([1-4])|第\s*([一二三四1-4])\s*季)/i.exec((text ?? '').normalize('NFKC'));
  return match ? `${match[1]}年Q${match[2] ?? QUARTERS[match[3]] ?? match[3]}` : '';
}

/** 季報內文只取標題行的季度。 */
export const publicReportPeriod = (context: string | undefined): string =>
  publicQuarter(/^季度報告：(.*)$/m.exec(context ?? '')?.[1]);

/** 問題內有否提及某些代號；只作比對，不會帶出原句。 */
export const mentionedSymbols = (question: string, symbols: string[]): string[] => [...new Set(symbols.filter((symbol) => {
  const ticker = symbol.trim();
  return ticker !== '' && new RegExp(`(^|[^A-Z0-9.])${ticker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Z0-9.]|$)`, 'i').test(question);
}))];

export interface PublicSearchQuery { topics: string[]; securities: SearchSecurity[]; period: string }

/**
 * 重建追問的搜尋範圍：固定主題、季度及允許的證券代號。
 * 問題內提及的代號與附加代號合併計算，全部受同一上限約束；提及的代號未經核實時，不會改以其他持倉代替。
 * 問題不能歸入任何公開主題而又沒有提及代號時，只查整體市場背景，不附加任何持倉代號。
 */
export function buildPublicSearchQuery(params: {
  question?: string; context?: string; assets: ListedAsset[]; mentioned?: string[]; listings?: ListedAsset[];
}): PublicSearchQuery {
  const verified = verifiedSecurities(params.assets, params.listings ?? []);
  const mentioned = new Set((params.mentioned ?? []).map((ticker) => ticker.trim().toUpperCase()).filter(Boolean));
  const topics = publicSearchTopics(params.question);
  const relevant = mentioned.size ? verified.filter((entry) => [...entry.aliases].some((alias) => mentioned.has(alias)))
    : topics.includes(GENERAL_TOPIC) ? [] : verified;
  return {
    topics,
    securities: relevant.slice(0, searchLimit(verified.length)).map(publicOnly),
    period: publicQuarter(params.question) || publicReportPeriod(params.context),
  };
}
