/**
 * 精確十進位運算（定點 18 位小數，以 BigInt 儲存）。
 * 金額一律先以完整精度加總，最後顯示時才捨入，避免浮點誤差累積。
 */
const SCALE = 18;
const UNIT = 10n ** 18n;

/** 已放大 10^18 倍的整數。只可用本檔函數運算。 */
export type Decimal = bigint;

export const ZERO: Decimal = 0n;
export const ONE: Decimal = UNIT;

function roundDivide(numerator: bigint, denominator: bigint): bigint {
  const negative = numerator < 0n !== denominator < 0n;
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  const rounded = (n * 2n + d) / (d * 2n);
  return negative ? -rounded : rounded;
}

/** 無法辨認、非有限或過大的輸入一律回傳 null，不會當作零。 */
export function parseDecimal(value: unknown): Decimal | null {
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d{1,3}))?$/.exec(String(value).trim());
  if (!match || !(match[2] || match[3])) return null;
  const fraction = match[3] ?? '';
  const shift = Number(match[4] ?? 0) - fraction.length + SCALE;
  if (shift > 80) return null;
  const digits = BigInt(`${match[2] ?? ''}${fraction}` || '0');
  const scaled = shift >= 0 ? digits * 10n ** BigInt(shift) : roundDivide(digits, 10n ** BigInt(-shift));
  return match[1] === '-' ? -scaled : scaled;
}

/** 只供程式內已知有效的常數或已核對值使用。 */
export function decimal(value: number | string): Decimal {
  const parsed = parseDecimal(value);
  if (parsed === null) throw new Error('數值格式無效。');
  return parsed;
}

export const multiply = (left: Decimal, right: Decimal): Decimal => roundDivide(left * right, UNIT);

export function divide(left: Decimal, right: Decimal): Decimal {
  if (right === 0n) throw new Error('除數不可為零。');
  return roundDivide(left * UNIT, right);
}

export const absolute = (value: Decimal): Decimal => (value < 0n ? -value : value);
export const sum = (values: Iterable<Decimal>): Decimal => {
  let total = 0n;
  for (const value of values) total += value;
  return total;
};

/** 四捨五入（遠離零）到指定小數位。 */
export function roundTo(value: Decimal, places: number): Decimal {
  if (places >= SCALE) return value;
  const factor = 10n ** BigInt(SCALE - places);
  return roundDivide(value, factor) * factor;
}

/** 儲存用的十進位字串，不使用科學記數法。 */
export function toText(value: Decimal): string {
  const magnitude = value < 0n ? -value : value;
  const fraction = (magnitude % UNIT).toString().padStart(SCALE, '0').replace(/0+$/, '');
  return `${value < 0n ? '-' : ''}${magnitude / UNIT}${fraction ? `.${fraction}` : ''}`;
}

/** 顯示用：固定小數位及千位分隔；-0.00 會寫成 0.00。 */
export function toFixedText(value: Decimal, places: number, options: { sign?: boolean } = {}): string {
  const rounded = roundTo(value, places);
  const magnitude = rounded < 0n ? -rounded : rounded;
  const whole = (magnitude / UNIT).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = places > 0 ? `.${(magnitude % UNIT).toString().padStart(SCALE, '0').slice(0, places)}` : '';
  const sign = rounded < 0n ? '-' : options.sign && rounded > 0n ? '+' : '';
  return `${sign}${whole}${fraction}`;
}

export const toNumber = (value: Decimal): number => Number(toText(value));
