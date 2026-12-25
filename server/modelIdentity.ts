import { listedSymbol, modelPublicCode, toQuoteSymbol, type ListedAsset } from './publicListing.js';

/**
 * 分析模型所見的資產識別方式，月報 2.0、舊版月報、季報、追問、資產分析及週期分析共用。
 * 已核實的公開代號照用；其餘資產一律改用中性標籤。自訂名稱、帳戶及私人備註不會送出。
 * 模型回覆內的中性標籤，由 restore 換回使用者自己的名稱，只在本系統內顯示。
 */
export interface ModelInstrument { ticker?: string; symbol?: string; name?: string; assetType?: string; currency?: string }
export type NamedListing = ListedAsset & { name?: string };

export interface ModelIdentity {
  /** 已核實者回傳公開代號，否則回傳中性標籤。 */
  identify(asset: ModelInstrument): string;
  isPublic(asset: ModelInstrument): boolean;
  /** 自訂名稱（情境、指標等並非資產者）改用中性字眼；同一原文沿用同一標籤，並可還原。 */
  neutral(prefix: string, original: string): string;
  /** 清除自由文字（使用者問題、背景、前文及系統訊息）內的自訂名稱、未核實代號及帳戶。 */
  scrub(text: string): string;
  /** 把回覆內的中性標籤換回原有名稱。 */
  restore(text: string): string;
}

const LABELS: Record<string, string> = { stock: '匿名證券', etf: '匿名證券', bond: '匿名債券', crypto: '匿名加密貨幣' };
const groupOf = (assetType: string | undefined) => (assetType === 'etf' ? 'stock' : assetType ?? '');
/** 與公開用語相同的名稱不能識別任何人，亦不可在文字內盲目替換。 */
const GENERIC = new Set(['現金', '港元', '美元', '日圓', '日元', '人民幣', '歐元', '英鎊', '港元現金', '美元現金', '日圓現金', '現金及現金等價物', '股票', '基金', '債券', '加密貨幣', '穩定幣', '黃金',
  '資產', '負債', '借貸', '儲蓄', '存款', '定期存款', '國債', '國庫券', 'CASH', 'STOCK', 'ETF', 'BOND', 'CRYPTO', 'HKD', 'USD', 'JPY', 'CNY', 'CNH', 'EUR', 'GBP', 'AUD', 'CAD', 'SGD', 'CHF', 'TWD', 'KRW']);
/** 帳戶名稱是固定選項；只在自由文字內出現時移除。 */
const ACCOUNTS = ['Futu', 'IB', '富途', '盈透'];

const letters = (index: number): string => (index < 26 ? '' : letters(Math.floor(index / 26) - 1)) + String.fromCharCode(65 + (index % 26));
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isWord = (char: string) => /[A-Za-z0-9]/.test(char);
const CJK = '\\u3400-\\u9fff';
/** 前後如屬同一個英文字或數字便不算提及；單一個漢字須獨立出現，以免拆散一般詞語。 */
function bounded(name: string): string {
  // 純數字代號只在獨立出現而不屬金額、日期或比率時才算提及，以免改動數字。
  if (/^\d+$/.test(name)) return `(?<![A-Za-z0-9.,$+\\-/])${name}(?![A-Za-z0-9%％/-]|[.,]\\d|\\s*(?:pp|萬|億|元|港元|美元|日圓|股|年|月|日|項|倍|HKD|USD|JPY|CNY|EUR|GBP))`;
  if (name.length === 1 && !isWord(name)) return `(?<![${CJK}])${escape(name)}(?![${CJK}])`;
  return `${isWord(name[0]) ? '(?<![A-Za-z0-9])' : ''}${escape(name)}${isWord(name.at(-1)!) ? '(?![A-Za-z0-9])' : ''}`;
}

export function createModelIdentity(instruments: ModelInstrument[], listings: NamedListing[] = []): ModelIdentity {
  const verified = new Set<string>();
  const codeKey = (assetType: string | undefined, code: string) => `${groupOf(assetType)}|${code}`;
  for (const listing of listings) {
    const code = modelPublicCode(listing);
    if (code) verified.add(codeKey(listing.assetType, code));
  }
  const publicCode = (asset: ModelInstrument): string | null => {
    const ticker = listedSymbol({ ...asset, symbol: asset.ticker ?? asset.symbol, assetType: asset.assetType ?? '' });
    if (!ticker || !asset.assetType || asset.assetType === 'cash') return null;
    const code = toQuoteSymbol({ ticker, assetType: asset.assetType, currency: asset.currency });
    return verified.has(codeKey(asset.assetType, code)) ? code : null;
  };

  const labels = new Map<string, string>();
  const originals = new Map<string, string>();
  const byTicker = new Map<string, string>();
  const counts = new Map<string, number>();
  const words = new Map<string, string>();
  const learn = (word: string | undefined, label: string) => {
    const text = (word ?? '').trim();
    if (!text || GENERIC.has(text.toUpperCase()) || /^\d{1,3}$/.test(text) || text.toUpperCase() === label) return;
    if (!words.has(text.toLowerCase())) words.set(text.toLowerCase(), label);
  };
  const identify = (asset: ModelInstrument): string => {
    const ticker = (asset.ticker ?? asset.symbol ?? '').trim();
    const name = (asset.name ?? '').trim();
    // 只有代號而沒有類別的引用，沿用同一代號已定的識別；從未見過者當作未核實。
    const known = asset.assetType === undefined ? byTicker.get(ticker.toUpperCase()) : undefined;
    if (known) return known;
    const code = publicCode(asset);
    const key = code ? codeKey(asset.assetType, code) : [groupOf(asset.assetType), ticker.toUpperCase(), (asset.currency ?? '').toUpperCase(), asset.assetType === 'cash' || !ticker ? name : ''].join('|');
    let label = labels.get(key);
    if (!label) {
      if (code) label = code;
      else {
        const prefix = asset.assetType === 'cash' ? `${/^[A-Za-z]{3}$/.test(asset.currency ?? '') ? asset.currency!.toUpperCase() : ''}現金` : LABELS[asset.assetType ?? ''] ?? '匿名資產';
        const count = counts.get(prefix) ?? 0;
        counts.set(prefix, count + 1);
        label = `${prefix}${letters(count)}`;
        originals.set(label, name || ticker);
      }
      labels.set(key, label);
    }
    // 同一代號如兼有未核實的用法，沒有註明類別的引用一律當作未核實。
    const previous = byTicker.get(ticker.toUpperCase());
    if (ticker && (previous === undefined || (!code && !originals.has(previous)))) byTicker.set(ticker.toUpperCase(), label);
    learn(name, label);
    if (!code) learn(ticker, label);
    return label;
  };
  instruments.forEach(identify);
  // 已封存或本期沒有持有的資產，名稱同樣須在自由文字內清除。
  for (const listing of listings) identify({ ticker: listedSymbol(listing), name: listing.name, assetType: listing.assetType, currency: listing.currency });

  const neutral = (prefix: string, original: string): string => {
    const text = original.trim();
    const key = `~${prefix}|${text}`;
    let label = labels.get(key);
    if (!label) {
      const count = counts.get(prefix) ?? 0;
      counts.set(prefix, count + 1);
      label = `${prefix}${letters(count)}`;
      labels.set(key, label);
      originals.set(label, text);
      learn(text, label);
    }
    return label;
  };
  const scrub = (text: string): string => {
    if (!text) return text;
    // 已換成標籤的部分原樣略過，重複處理亦不會改變結果。
    const own = [...originals.keys()].sort((left, right) => right.length - left.length).map((label) => `${escape(label)}(?![A-Z])`);
    const known = [...words.keys()].sort((left, right) => right.length - left.length).map(bounded);
    const accounts = new RegExp(ACCOUNTS.map(bounded).join('|'), 'g');
    const patterns = [...own, ...known];
    const cleaned = patterns.length ? text.replace(new RegExp(patterns.join('|'), 'gi'), (found) => (originals.has(found) ? found : words.get(found.toLowerCase()) ?? found)) : text;
    return cleaned.replace(accounts, '某帳戶');
  };
  const restore = (text: string): string => {
    if (!text || !originals.size) return text;
    const known = [...originals.keys()].sort((left, right) => right.length - left.length);
    return text.replace(new RegExp(`(?:${known.map(escape).join('|')})(?![A-Z])`, 'g'), (found) => originals.get(found) ?? found);
  };
  return { identify, isPublic: (asset) => publicCode(asset) !== null, neutral, scrub, restore };
}
