import type { Firestore } from 'firebase-admin/firestore';
import { parseAiCycleSignal } from './aiCycleCore.js';
import { numeric, reportPortfolioRef } from './reportV2Shared.js';
import { classifyEvidence, evidenceId, EVIDENCE_QUERY_VERSION, MACRO_SCOPES, plainText, publicationRange } from '../src/lib/reportV2/evidence.js';
import { hongKongDate, parseInstant, shiftDate } from '../src/lib/reportV2/period.js';
import type { AttemptOutcome, MacroScope, RawEvidence, SourceAttempt } from '../src/types/reportV2Phase4';

/** 宏觀證據收集，預設關閉；只控制免費官方數據。關閉時只讀取已保存的證據，不連線。 */
export const isMacroEvidenceEnabled = () => process.env.REPORT_V2_MACRO_EVIDENCE === 'true';
/** 收費備援搜尋，獨立開關，預設關閉；有搜尋憑證亦不會因此啟用。 */
export const isPaidSearchEnabled = () => process.env.REPORT_V2_PAID_SEARCH === 'true';

export interface EvidenceRequest { monthKey: string; startAt: string; cutoffAt: string; scopes: MacroScope[]; now: () => number; timeoutMs: number }
/** 可替換的證據來源。只會收到月份、截止時間及範圍，不會收到任何持倉、金額或帳戶資料。 */
export interface EvidenceSource { name: string; role: 'primary' | 'backup'; scopes: MacroScope[]; collect(request: EvidenceRequest): Promise<RawEvidence[]> }
export class EvidenceSourceError extends Error {
  constructor(readonly kind: 'temporary' | 'quota' | 'failed', message: string) { super(message); this.name = 'EvidenceSourceError'; }
}

const MAX_TRIES = 2;
const TOTAL_BUDGET_MS = 30_000;
const REQUEST_TIMEOUT_MS = 8_000;
/** 通用程式名稱，不含使用者或專案資料，亦不冒充瀏覽器。 */
const CLIENT_NAME = 'portfolio-report/1.0';
const MAX_ITEMS = 120;
const MAX_ATTEMPTS = 60;
const evidenceRef = (db: Firestore, monthKey: string) => reportPortfolioRef(db).collection('analysisSettings').doc(`report-v2-evidence-${monthKey}`);

export interface SavedEvidence { version: number; raw: RawEvidence[]; attempts: SourceAttempt[] }
/** 快取必須同時符合月份、截止時間及查詢版本，否則當作沒有。 */
export async function readEvidence(monthKey: string, period: { startAt: string; endAt: string }, db: Firestore): Promise<SavedEvidence> {
  const data = (await evidenceRef(db, monthKey).get()).data();
  const version = numeric(data?.version) ?? 0;
  const matched = data?.monthKey === monthKey && data.startAt === period.startAt && data.cutoffAt === period.endAt && data.queryVersion === EVIDENCE_QUERY_VERSION;
  return { version, raw: matched ? data.raw as RawEvidence[] : [], attempts: matched ? data.attempts as SourceAttempt[] : [] };
}

const outcomeOf = (error: unknown): AttemptOutcome => {
  if (error instanceof EvidenceSourceError) return error.kind;
  const message = error instanceof Error ? `${error.name} ${error.message}` : '';
  if (/quota|rate limit|resource exhausted|spending cap|429/i.test(message)) return 'quota';
  return /abort|timeout|network|fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|socket|5\d\d/i.test(message) ? 'temporary' : 'failed';
};

/**
 * 按主來源、備援的次序補足仍然缺少的範圍。
 * 暫時失敗最多試兩次；達到配額上限即轉用下一來源；任何失敗都不會阻塞報表。
 */
export async function collectEvidence(input: {
  monthKey: string; startAt: string; cutoffAt: string; sources: EvidenceSource[]; saved: Pick<SavedEvidence, 'raw' | 'attempts'>; now: () => number; budgetMs?: number; wait?: (ms: number) => Promise<void>;
}): Promise<{ raw: RawEvidence[]; attempts: SourceAttempt[]; changed: boolean }> {
  const { monthKey, startAt, cutoffAt, now } = input;
  const [startMs, cutoffMs] = [parseInstant(startAt)!, parseInstant(cutoffAt)!];
  const wait = input.wait ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));
  const clock = Date.now();
  // 因總時限而中止後即視為用盡；計時器可能早一毫秒觸發，不可再試一次。
  let exhausted = false;
  const remaining = () => (exhausted ? 0 : (input.budgetMs ?? TOTAL_BUDGET_MS) - (Date.now() - clock));
  const found = new Map(input.saved.raw.map((entry) => [evidenceId(entry), entry]));
  const attempts = [...input.saved.attempts];
  const covered = (scope: MacroScope) => [...found.values()].some((entry) => entry.scope === scope && classifyEvidence(entry, startMs, cutoffMs) === 'usable');
  const before = `${found.size}|${attempts.length}`;
  const run = async (source: EvidenceSource, scopes: MacroScope[]) => {
    for (let attempt = 1; attempt <= MAX_TRIES; attempt += 1) {
      const record = (outcome: AttemptOutcome, usable = 0) => attempts.push({ source: source.name, role: source.role, scopes, attempt, outcome, at: new Date(now()).toISOString(), usable });
      const left = remaining();
      const timeoutMs = Math.min(left, REQUEST_TIMEOUT_MS * 2);
      if (timeoutMs <= 0) { record('budget'); return; }
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const limit = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { exhausted ||= timeoutMs === left; reject(new EvidenceSourceError('temporary', 'timeout')); }, timeoutMs); });
        const entries = (await Promise.race([source.collect({ monthKey, startAt, cutoffAt, scopes, now, timeoutMs }), limit])).filter((entry) => scopes.includes(entry.scope as MacroScope));
        // 只保存可判定時間的資料；其餘不採用，但仍計入未採用數量，因此一併交回。
        for (const entry of entries.slice(0, MAX_ITEMS)) if (!found.has(evidenceId(entry))) found.set(evidenceId(entry), entry);
        const usable = entries.filter((entry) => classifyEvidence(entry, startMs, cutoffMs) === 'usable').length;
        record(usable ? 'ok' : 'empty', usable);
        return;
      } catch (error) {
        const outcome = outcomeOf(error);
        record(outcome);
        if (outcome !== 'temporary') return;
        if (attempt < MAX_TRIES && remaining() > 500) await wait(400);
      } finally { clearTimeout(timer); }
    }
  };
  for (const role of ['primary', 'backup'] as const) {
    // 主來源各有不同資料，未曾成功者均會查詢；備援只補仍然缺少的範圍。
    for (const source of input.sources.filter((entry) => entry.role === role)) {
      const done = (scope: MacroScope) => role === 'backup' || attempts.some((entry) => entry.source === source.name && entry.outcome === 'ok' && entry.scopes.includes(scope));
      const scopes = source.scopes.filter((scope) => !covered(scope) || !done(scope));
      if (scopes.length) await run(source, scopes);
    }
  }
  return { raw: [...found.values()].slice(0, MAX_ITEMS), attempts: attempts.slice(-MAX_ATTEMPTS), changed: `${found.size}|${attempts.length}` !== before };
}

/** 補足並保存本月證據；已保存者不會改寫。並行的工作只有一個能寫入同一版本。 */
export async function refreshEvidence(monthKey: string, period: { startAt: string; endAt: string }, dependencies: { db: Firestore; now: () => number; sources?: EvidenceSource[]; wait?: (ms: number) => Promise<void> }): Promise<SavedEvidence> {
  const { db, now } = dependencies;
  const saved = await readEvidence(monthKey, period, db);
  const result = await collectEvidence({ monthKey, startAt: period.startAt, cutoffAt: period.endAt, saved, now, sources: dependencies.sources ?? publicEvidenceSources(db), wait: dependencies.wait });
  if (!result.changed) return saved;
  const version = saved.version + 1;
  const next = { version, monthKey, startAt: period.startAt, cutoffAt: period.endAt, queryVersion: EVIDENCE_QUERY_VERSION, updatedAt: new Date(now()).toISOString(), raw: result.raw, attempts: result.attempts };
  const ref = evidenceRef(db, monthKey);
  const written = await db.runTransaction(async (transaction) => {
    if ((numeric((await transaction.get(ref)).data()?.version) ?? 0) !== saved.version) return false;
    transaction.set(ref, next);
    transaction.create(ref.collection('history').doc(`v${String(version).padStart(5, '0')}`), next);
    return true;
  });
  // 另一個工作已搶先保存：採用已保存的版本，令兩份報告的內容一致。
  return written ? { version, raw: result.raw, attempts: result.attempts } : readEvidence(monthKey, period, db);
}

async function request(url: string, timeoutMs: number, init: RequestInit = {}): Promise<Response> {
  let response: Response;
  try { response = await fetch(url, { ...init, signal: AbortSignal.timeout(Math.max(1, Math.min(timeoutMs, REQUEST_TIMEOUT_MS))) }); }
  catch { throw new EvidenceSourceError('temporary', '連線失敗或逾時'); }
  if (response.status === 429) throw new EvidenceSourceError('quota', 'HTTP 429');
  if (response.status >= 500 || response.status === 408) throw new EvidenceSourceError('temporary', `HTTP ${response.status}`);
  if (!response.ok) throw new EvidenceSourceError('failed', `HTTP ${response.status}`);
  return response;
}

/** 之後第若干個平日（星期一至五）在世界標準時間完結時，約為美東傍晚。 */
function endOfWeekdayAfter(date: string, count: number): string {
  let day = date;
  for (let passed = 0; passed < count;) { day = shiftDate(day, 1); if (![0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay())) passed += 1; }
  return `${day}T23:59:00Z`;
}
/** 每日利率於下一工作日公佈；多留一個平日以涵蓋美國假期，寧可遲認不可早認。 */
const dailyRelease = (date: string) => endOfWeekdayAfter(date, 2);
/** 每週匯率於下星期一公佈，遇假期順延；一律當作星期二完結時。 */
const weeklyRelease = (date: string) => { const weekday = new Date(`${date}T00:00:00Z`).getUTCDay(); return `${shiftDate(date, 9 - weekday)}T23:59:00Z`; };
interface Series { id: string; scope: MacroScope; title: string; unit: string; publisher: string; release: (date: string) => string }
const TREASURY = '美國聯邦儲備局每日利率，經聖路易斯聯邦儲備銀行資料庫';
const FX = '美國聯邦儲備局每週匯率，經聖路易斯聯邦儲備銀行資料庫';
/** 只選用公佈後甚少修訂的每日市場數據；會追溯修訂的統計另由歷史版本資料庫提供。 */
export const FRED_SERIES: Series[] = [
  { id: 'DGS10', scope: 'rates_growth', title: '美國十年期國債收益率', unit: '%', publisher: TREASURY, release: dailyRelease },
  { id: 'DGS2', scope: 'rates_growth', title: '美國兩年期國債收益率', unit: '%', publisher: TREASURY, release: dailyRelease },
  { id: 'DFF', scope: 'rates_growth', title: '美國聯邦基金有效利率', unit: '%', publisher: TREASURY, release: dailyRelease },
  { id: 'DEXHKUS', scope: 'fx_flows', title: '美元兌港元匯率', unit: '港元', publisher: FX, release: weeklyRelease },
  { id: 'DEXJPUS', scope: 'fx_flows', title: '美元兌日圓匯率', unit: '日圓', publisher: FX, release: weeklyRelease },
];

export function toSeriesEvidence(series: Series, csv: string, period: { startAt: string; cutoffAt: string }, retrievedAt: string): RawEvidence[] {
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  if (header.split(',')[1]?.trim() !== series.id) throw new EvidenceSourceError('failed', '來源沒有回傳所要求的系列');
  const cutoff = parseInstant(period.cutoffAt)!;
  const points = lines.map((line) => line.split(',')).flatMap(([date, value]) => (/^\d{4}-\d{2}-\d{2}$/.test(date) && /^-?\d+(?:\.\d+)?$/.test(value ?? '') ? [{ date, value, publishedAt: series.release(date) }] : []));
  const monthStart = hongKongDate(parseInstant(period.startAt)!);
  const monthEnd = hongKongDate(cutoff - 1);
  const known = points.filter((point) => parseInstant(point.publishedAt)! < cutoff);
  const previous = known.filter((point) => point.date < monthStart).at(-1);
  const current = known.filter((point) => point.date >= monthStart).at(-1);
  const later = points.filter((point) => point.date <= monthEnd && parseInstant(point.publishedAt)! >= cutoff && parseInstant(point.publishedAt)! <= parseInstant(retrievedAt)!).at(-1);
  return [current && { ...current, previous: previous?.value ?? null }, later && { ...later, previous: current?.value ?? null }].flatMap((point) => (point ? [{
    scope: series.scope, title: series.title, period: point.date, publishedAt: point.publishedAt, publicationBasis: 'release_schedule' as const, value: point.value, previous: point.previous, unit: series.unit,
    sourceName: series.publisher, sourceUrl: `https://fred.stlouisfed.org/series/${series.id}`, retrievedAt,
  }] : []));
}

const fredSource = (scope: MacroScope): EvidenceSource => ({
  name: scope === 'rates_growth' ? '聯儲局利率資料庫' : '聯儲局匯率資料庫', role: 'primary', scopes: [scope],
  async collect({ startAt, cutoffAt, now, timeoutMs }) {
    const [from, to] = [shiftDate(hongKongDate(parseInstant(startAt)!), -14), hongKongDate(parseInstant(cutoffAt)! - 1)];
    const results = await Promise.allSettled(FRED_SERIES.filter((series) => series.scope === scope).map(async (series) => {
      const response = await request(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${series.id}&cosd=${from}&coed=${to}`, timeoutMs, { headers: { Accept: 'text/csv', 'User-Agent': CLIENT_NAME } });
      return toSeriesEvidence(series, await response.text(), { startAt, cutoffAt }, new Date(now()).toISOString());
    }));
    const entries = results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
    if (!entries.length) { const failed = results.find((result) => result.status === 'rejected'); if (failed) throw (failed as PromiseRejectedResult).reason; }
    return entries;
  },
});

/** 會追溯修訂的統計：逐日查閱官方歷史版本，只採用截止前已存在的數值。 */
export const VINTAGE_SERIES = [
  { id: 'CPIAUCSL', title: '美國消費物價指數（經季節調整）', unit: '點', publisher: '美國勞工統計局，經聖路易斯聯邦儲備銀行歷史版本資料庫' },
  { id: 'UNRATE', title: '美國失業率', unit: '%', publisher: '美國勞工統計局，經聖路易斯聯邦儲備銀行歷史版本資料庫' },
  { id: 'PAYEMS', title: '美國非農業就業人數', unit: '千人', publisher: '美國勞工統計局，經聖路易斯聯邦儲備銀行歷史版本資料庫' },
  { id: 'A191RL1Q225SBEA', title: '美國實質國內生產總值按季年率', unit: '%', publisher: '美國經濟分析局，經聖路易斯聯邦儲備銀行歷史版本資料庫' },
];
type Points = Array<{ period: string; value: string }>;
type ReadVintages = (id: string, dates: string[]) => Promise<Map<string, Points>>;
const VINTAGES_PER_REQUEST = 12;
const LATER_DAYS = 24;

/** 每欄必須是所要求的系列及版本日期，否則整份不採用。 */
export function parseVintages(id: string, dates: string[], csv: string): Map<string, Points> {
  const [header, ...lines] = csv.trim().split(/\r?\n/).map((line) => line.split(',').map((cell) => cell.trim()));
  if (dates.some((date, index) => header[index + 1] !== `${id}_${date.replaceAll('-', '')}`)) throw new EvidenceSourceError('failed', '來源沒有回傳所要求的歷史版本');
  return new Map(dates.map((date, index) => [date, lines.flatMap((cells) => (/^\d{4}-\d{2}-\d{2}$/.test(cells[0]) && /^-?\d+(?:\.\d+)?$/.test(cells[index + 1] ?? '') ? [{ period: cells[0], value: cells[index + 1] }] : []))]));
}

const daysBetween = (from: string, to: string) => { const days: string[] = []; for (let day = from; day <= to; day = shiftDate(day, 1)) days.push(day); return days; };

/** 找出截止前最後一個可確定的數值及其公佈日期；其後的新數值或修訂只列為事後補充。 */
export async function readVintageEvidence(series: typeof VINTAGE_SERIES[number], period: { startAt: string; cutoffAt: string }, retrievedAt: string, read: ReadVintages): Promise<RawEvidence[]> {
  const baseline = shiftDate(hongKongDate(parseInstant(period.startAt)!), -1);
  // 版本只有日期；截止日兩日前的版本，在任何時區均已於截止前公佈。
  const safe = shiftDate(hongKongDate(parseInstant(period.cutoffAt)!), -2);
  const today = new Date(parseInstant(retrievedAt)!).toISOString().slice(0, 10);
  const end = [shiftDate(safe, LATER_DAYS), shiftDate(today, -1)].sort()[0];
  if (end < safe) return [];
  const edges = await read(series.id, [...new Set([baseline, safe, end])]);
  const latest = (points: Points | undefined) => ({ current: points?.at(-1), previous: points?.at(-2)?.value ?? null });
  const same = (left: Points | undefined, right: Points | undefined) => { const [a, b] = [latest(left).current, latest(right).current]; return a?.period === b?.period && a?.value === b?.value; };
  const change = async (from: string, to: string): Promise<RawEvidence[]> => {
    const { current, previous } = latest(edges.get(to));
    if (!current || same(edges.get(from), edges.get(to))) return [];
    const days = daysBetween(shiftDate(from, 1), to);
    const chunks = Array.from({ length: Math.ceil(days.length / VINTAGES_PER_REQUEST) }, (_, index) => days.slice(index * VINTAGES_PER_REQUEST, (index + 1) * VINTAGES_PER_REQUEST));
    const versions = new Map((await Promise.all(chunks.map((chunk) => read(series.id, chunk)))).flatMap((entries) => [...entries]));
    // 由最後一日向前找出這個數值連續存在的第一日，即首次公佈或修訂日期。
    let published: string | null = null;
    for (const day of [...days].reverse()) { if (!same(versions.get(day), edges.get(to))) break; published = day; }
    if (!published) return [];
    return [{ scope: 'rates_growth', title: series.title, period: current.period, publishedAt: published, publicationBasis: 'vintage_date', value: current.value, previous, unit: series.unit, sourceName: series.publisher, sourceUrl: `https://alfred.stlouisfed.org/series?seid=${series.id}`, retrievedAt }];
  };
  return (await Promise.all([change(baseline, safe), ...(end > safe ? [change(safe, end)] : [])])).flat();
}

const vintageSource: EvidenceSource = {
  name: '聯儲局統計歷史版本資料庫', role: 'primary', scopes: ['rates_growth'],
  async collect({ startAt, cutoffAt, now, timeoutMs }) {
    const from = shiftDate(hongKongDate(parseInstant(startAt)!), -400);
    const read: ReadVintages = async (id, dates) => {
      const each = (value: string) => dates.map(() => value).join(',');
      const response = await request(`https://alfred.stlouisfed.org/graph/alfredgraph.csv?id=${each(id)}&vintage_date=${dates.join(',')}&cosd=${each(from)}&coed=${each(dates.at(-1)!)}`, timeoutMs, { headers: { Accept: 'text/csv', 'User-Agent': CLIENT_NAME } });
      return parseVintages(id, dates, await response.text());
    };
    const results = await Promise.allSettled(VINTAGE_SERIES.map((series) => readVintageEvidence(series, { startAt, cutoffAt }, new Date(now()).toISOString(), read)));
    const entries = results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
    if (!entries.length) { const failed = results.find((result) => result.status === 'rejected'); if (failed) throw (failed as PromiseRejectedResult).reason; }
    return entries;
  },
};

/** 只採用在報告月份內產生的週期訊號；只有其他月份的訊號時如實列為缺失，不倒填。 */
const aiCycleSource = (db: Firestore): EvidenceSource => ({
  name: '人工智能週期監察紀錄', role: 'primary', scopes: ['ai'],
  async collect({ now }) {
    const json = (await reportPortfolioRef(db).collection('aiCycle').doc('latest').get()).data()?.signalJson;
    if (typeof json !== 'string') return [];
    let signal: ReturnType<typeof parseAiCycleSignal>;
    try { signal = parseAiCycleSignal(JSON.parse(json)); } catch { throw new EvidenceSourceError('failed', '週期訊號無效'); }
    const base = { scope: 'ai' as const, period: signal.as_of_date, publishedAt: signal.generated_at, publicationBasis: 'internal_record' as const, previous: null, sourceName: '人工智能週期監察系統', sourceUrl: null, retrievedAt: new Date(now()).toISOString() };
    return ([['人工智能變現指數', signal.ami.score], ['人工智能泡沫風險指數', signal.abri.score]] as const)
      .flatMap(([title, score]) => (typeof score === 'number' && Number.isFinite(score) ? [{ ...base, title, value: String(Number(score.toFixed(2))), unit: '分' }] : []));
  },
});

/** 備援搜尋只接受以下主要發佈機構的網頁。 */
const PUBLISHERS: Record<string, string> = {
  'federalreserve.gov': '美國聯邦儲備局', 'bls.gov': '美國勞工統計局', 'bea.gov': '美國經濟分析局', 'treasury.gov': '美國財政部', 'sec.gov': '美國證券交易委員會', 'hkma.gov.hk': '香港金融管理局', 'info.gov.hk': '香港政府新聞公報',
  'censtatd.gov.hk': '香港政府統計處', 'boj.or.jp': '日本央行', 'ecb.europa.eu': '歐洲中央銀行', 'imf.org': '國際貨幣基金組織', 'nvidianews.nvidia.com': '輝達新聞室', 'news.microsoft.com': '微軟新聞室', 'abc.xyz': 'Alphabet 投資者關係', 'investor.atmeta.com': 'Meta 投資者關係', 'ir.aboutamazon.com': '亞馬遜投資者關係',
};
const publisherOf = (value: string): string | null => {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.port || url.username) return null;
    return Object.entries(PUBLISHERS).find(([domain]) => url.hostname === domain || url.hostname.endsWith(`.${domain}`))?.[1] ?? null;
  } catch { return null; }
};
const decode = (text: string) => text.replace(/<[^>]+>/g, ' ').replace(/&#(\d+);/g, (_all, code) => String.fromCodePoint(Number(code) <= 0x10ffff ? Number(code) : 32)).replace(/&quot;/g, '"').replace(/&#x27;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** 標題及發佈時間只取自網頁本身的標記，不採用搜尋模型所報的內容；沒有標記即不採用。 */
export function readPublication(html: string): { title: string; publishedAt: string } | null {
  const meta = (names: string) => {
    for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) if (new RegExp(`(?:name|property|itemprop)\\s*=\\s*["'](?:${names})["']`, 'i').test(tag)) { const content = /content\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag); if (content) return content[1] ?? content[2]; }
    return null;
  };
  const raw = (meta('article:published_time|datePublished|dc\\.date\\.issued|dcterms\\.issued|publishdate|publish-date|pubdate') ?? /"datePublished"\s*:\s*"([^"]+)"/i.exec(html)?.[1] ?? '').trim();
  const publishedAt = publicationRange(raw) ? raw : /^\d{4}-\d{2}-\d{2}(?=[T ])/.exec(raw)?.[0] ?? null;
  const title = plainText(decode(meta('og:title') ?? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? ''), 160);
  return title && publishedAt && publicationRange(publishedAt) ? { title, publishedAt } : null;
}

const TOPICS: Record<MacroScope, string> = {
  rates_growth: '利率決定、通脹、就業及經濟增長的官方公佈', fx_flows: '美元、主要貨幣匯率政策及資金流的官方公佈', ai: '大型科技公司的人工智能資本開支、收入及晶片需求的公司公佈', crypto: '加密資產的監管決定及現貨基金的官方公佈',
};
/** 只送出固定公開主題及日期，不含任何持倉或代號。 */
export const searchPrompt = (request: Pick<EvidenceRequest, 'scopes' | 'startAt' | 'cutoffAt'>) => [
  `請使用搜尋，找出在 ${request.startAt} 至 ${request.cutoffAt} 之前（不包括該刻）首次公佈的官方或公司原始文件。`,
  '每個主題最多三項，只接受下列網域的原始公佈頁面，不接受新聞轉載：', Object.keys(PUBLISHERS).join('、'),
  '主題：', ...request.scopes.map((scope) => `- ${scope}：${TOPICS[scope]}`),
  '只輸出 JSON 陣列，每項為 {"scope":"主題代碼","url":"原始公佈頁面網址"}，不要輸出其他文字。找不到便輸出 []。',
].join('\n');
type SearchCall = (prompt: string, range: { startTime: string; endTime: string }, timeoutMs: number) => Promise<string>;

async function geminiSearch(prompt: string, range: { startTime: string; endTime: string }, timeoutMs: number): Promise<string> {
  const key = process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim();
  if (!key) throw new EvidenceSourceError('failed', '沒有搜尋憑證');
  const model = process.env.GROUNDED_GEMINI_MODEL?.trim() || 'gemini-2.5-flash';
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], tools: [{ googleSearch: { timeRangeFilter: range } }] }),
  });
  if (!response.ok) throw new EvidenceSourceError(response.status === 429 ? 'quota' : response.status >= 500 ? 'temporary' : 'failed', `HTTP ${response.status}`);
  const payload = await response.json() as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
  return payload.candidates?.[0]?.content?.parts?.map((part) => part.text ?? '').join('') ?? '';
}

/** 逐次核對轉址，任何一步離開核准網域即放棄。 */
async function readPage(url: string, timeoutMs: number): Promise<{ url: string; html: string } | null> {
  let target = url;
  for (let hop = 0; hop < 4; hop += 1) {
    if (!publisherOf(target)) return null;
    const response = await fetch(target, { redirect: 'manual', headers: { Accept: 'text/html', 'User-Agent': CLIENT_NAME }, signal: AbortSignal.timeout(Math.max(1, Math.min(timeoutMs, REQUEST_TIMEOUT_MS))) });
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) { target = new URL(location, target).href; continue; }
    if (!response.ok || !/html/i.test(response.headers.get('content-type') ?? '')) return null;
    return { url: target, html: (await response.text()).slice(0, 1_500_000) };
  }
  return null;
}

/** 備援：搜尋只用來找出原始公佈頁面；標題及日期由頁面核實，搜尋所報的數字一律不採用。 */
export const searchSource = (search: SearchCall = geminiSearch, page: typeof readPage = readPage): EvidenceSource => ({
  name: '限定日期的公開搜尋', role: 'backup', scopes: MACRO_SCOPES,
  async collect({ scopes, startAt, cutoffAt, now, timeoutMs }) {
    const range = { startTime: new Date(parseInstant(startAt)!).toISOString(), endTime: new Date(parseInstant(cutoffAt)!).toISOString() };
    const answer = await search(searchPrompt({ scopes, startAt, cutoffAt }), range, Math.floor(timeoutMs * 0.7));
    let listed: unknown;
    try { listed = JSON.parse(/\[[\s\S]*\]/.exec(answer)?.[0] ?? '[]'); } catch { throw new EvidenceSourceError('failed', '搜尋回覆格式無效'); }
    const chosen = (Array.isArray(listed) ? listed : []).filter((entry): entry is { scope: MacroScope; url: string } => scopes.includes(entry?.scope) && typeof entry.url === 'string' && publisherOf(entry.url) !== null).slice(0, 12);
    const entries = await Promise.all(chosen.map(async (entry): Promise<RawEvidence[]> => {
      try {
        const document = await page(entry.url, Math.floor(timeoutMs * 0.3));
        const publication = document && readPublication(document.html);
        if (!document || !publication || !publisherOf(document.url)) return [];
        return [{ scope: entry.scope, ...publication, period: null, publicationBasis: parseInstant(publication.publishedAt) === null ? 'stated_date' : 'stated_time', value: null, previous: null, unit: null, sourceName: publisherOf(document.url)!, sourceUrl: document.url, retrievedAt: new Date(now()).toISOString() }];
      } catch { return []; }
    }));
    return entries.flat();
  },
});

export function publicEvidenceSources(db: Firestore): EvidenceSource[] {
  return [fredSource('rates_growth'), fredSource('fx_flows'), aiCycleSource(db), vintageSource, ...(isPaidSearchEnabled() && (process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim()) ? [searchSource()] : [])];
}
