/**
 * 同步 SHA-256。瀏覽器及伺服器須得出同一份輸入摘要，
 * 而瀏覽器內建介面只有非同步版本，因此在此提供純函數版本。
 */
const K = new Uint32Array(64);
const INITIAL = new Uint32Array(8);
{
  // 常數為首 64 個質數立方根（及首 8 個質數平方根）的小數部分。
  let candidate = 2;
  let count = 0;
  const isPrime = (value: number) => {
    for (let factor = 2; factor * factor <= value; factor += 1) if (value % factor === 0) return false;
    return true;
  };
  const fractionBits = (value: number) => ((value - Math.floor(value)) * 0x100000000) >>> 0;
  while (count < 64) {
    if (isPrime(candidate)) {
      if (count < 8) INITIAL[count] = fractionBits(Math.sqrt(candidate));
      K[count] = fractionBits(Math.cbrt(candidate));
      count += 1;
    }
    candidate += 1;
  }
}

const rotate = (value: number, bits: number) => (value >>> bits) | (value << (32 - bits));

export function sha256(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const length = Math.ceil((bytes.length + 9) / 64) * 64;
  const buffer = new Uint8Array(length);
  buffer.set(bytes);
  buffer[bytes.length] = 0x80;
  const view = new DataView(buffer.buffer);
  view.setUint32(length - 8, Math.floor((bytes.length * 8) / 0x100000000));
  view.setUint32(length - 4, (bytes.length * 8) >>> 0);
  const state = Uint32Array.from(INITIAL);
  const w = new Uint32Array(64);
  for (let offset = 0; offset < length; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotate(w[i - 15], 7) ^ rotate(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotate(w[i - 2], 17) ^ rotate(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = state;
    for (let i = 0; i < 64; i += 1) {
      const t1 = (h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
      const t2 = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    [a, b, c, d, e, f, g, h].forEach((value, i) => { state[i] = (state[i] + value) >>> 0; });
  }
  return [...state].map((value) => value.toString(16).padStart(8, '0')).join('');
}

/** 鍵值排序後的 JSON，確保相同資料必得相同摘要。 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export const digestOf = (value: unknown): string => sha256(canonicalJson(value));
