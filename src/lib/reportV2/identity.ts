import { normalizeCurrencyCode } from '../currency.js';

interface Instrument { ticker: string; name?: string; assetType: string; currency: string; instrumentId?: string | null }

/** 股票與基金同屬上市證券；同一代號登記為不同類型時，仍是同一項資產。 */
export const assetClassOf = (assetType: string) => (assetType === 'stock' || assetType === 'etf' ? 'listed' : assetType);
export const isListedClass = (assetType: string) => assetClassOf(assetType) === 'listed';

/** 同一證券的不同寫法統一為一個代號，例如 700、0700 及 0700.HK；其餘代號只統一大小寫。 */
export function canonicalCode(ticker: string, assetType: string, currency: string): string {
  const code = ticker.trim().toUpperCase();
  if (!isListedClass(assetType)) return code;
  const market = normalizeCurrencyCode(currency);
  const hongKong = /^0*(\d{1,5})(?:\.HK)?$/.exec(code);
  if (market === 'HKD' && hongKong) return `${hongKong[1].padStart(4, '0')}.HK`;
  const japan = /^(\d{3}[\dA-Z])(?:\.T)?$/.exec(code);
  if (market === 'JPY' && japan) return `${japan[1]}.T`;
  return market === 'USD' && /^[A-Z]{1,5}[.][A-Z]$/.test(code) ? code.replace('.', '-') : code;
}

/** 標準資產識別碼。代號相同但幣別、合約或槓桿不同者，屬於不同資產。 */
export const instrumentKey = (entry: Instrument) => [
  assetClassOf(entry.assetType), canonicalCode(entry.ticker || entry.name || '', entry.assetType, entry.currency),
  normalizeCurrencyCode(entry.currency || ''), entry.instrumentId ?? '',
].join('|');
