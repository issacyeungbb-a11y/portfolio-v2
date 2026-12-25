import { parseAiCycleSignal } from "./aiCycleCore.js";
import { numeric, reportPortfolioRef } from "./reportV2Shared.js";
import { classifyEvidence, evidenceId, EVIDENCE_QUERY_VERSION, MACRO_SCOPES, plainText, publicationRange } from "../src/lib/reportV2/evidence.js";
import { hongKongDate, parseInstant, shiftDate } from "../src/lib/reportV2/period.js";
const isMacroEvidenceEnabled = () => process.env.REPORT_V2_MACRO_EVIDENCE === "true";
const isPaidSearchEnabled = () => process.env.REPORT_V2_PAID_SEARCH === "true";
class EvidenceSourceError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
    this.name = "EvidenceSourceError";
  }
  kind;
}
const MAX_TRIES = 2;
const TOTAL_BUDGET_MS = 3e4;
const REQUEST_TIMEOUT_MS = 8e3;
const CLIENT_NAME = "portfolio-report/1.0";
const MAX_ITEMS = 120;
const MAX_ATTEMPTS = 60;
const evidenceRef = (db, monthKey) => reportPortfolioRef(db).collection("analysisSettings").doc(`report-v2-evidence-${monthKey}`);
async function readEvidence(monthKey, period, db) {
  const data = (await evidenceRef(db, monthKey).get()).data();
  const version = numeric(data?.version) ?? 0;
  const matched = data?.monthKey === monthKey && data.startAt === period.startAt && data.cutoffAt === period.endAt && data.queryVersion === EVIDENCE_QUERY_VERSION;
  return { version, raw: matched ? data.raw : [], attempts: matched ? data.attempts : [] };
}
const outcomeOf = (error) => {
  if (error instanceof EvidenceSourceError) return error.kind;
  const message = error instanceof Error ? `${error.name} ${error.message}` : "";
  if (/quota|rate limit|resource exhausted|spending cap|429/i.test(message)) return "quota";
  return /abort|timeout|network|fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|socket|5\d\d/i.test(message) ? "temporary" : "failed";
};
async function collectEvidence(input) {
  const { monthKey, startAt, cutoffAt, now } = input;
  const [startMs, cutoffMs] = [parseInstant(startAt), parseInstant(cutoffAt)];
  const wait = input.wait ?? ((ms) => new Promise((resolve) => {
    setTimeout(resolve, ms);
  }));
  const clock = Date.now();
  let exhausted = false;
  const remaining = () => exhausted ? 0 : (input.budgetMs ?? TOTAL_BUDGET_MS) - (Date.now() - clock);
  const found = new Map(input.saved.raw.map((entry) => [evidenceId(entry), entry]));
  const attempts = [...input.saved.attempts];
  const covered = (scope) => [...found.values()].some((entry) => entry.scope === scope && classifyEvidence(entry, startMs, cutoffMs) === "usable");
  const before = `${found.size}|${attempts.length}`;
  const run = async (source, scopes) => {
    for (let attempt = 1; attempt <= MAX_TRIES; attempt += 1) {
      const record = (outcome, usable = 0) => attempts.push({ source: source.name, role: source.role, scopes, attempt, outcome, at: new Date(now()).toISOString(), usable });
      const left = remaining();
      const timeoutMs = Math.min(left, REQUEST_TIMEOUT_MS * 2);
      if (timeoutMs <= 0) {
        record("budget");
        return;
      }
      let timer;
      try {
        const limit = new Promise((_resolve, reject) => {
          timer = setTimeout(() => {
            exhausted ||= timeoutMs === left;
            reject(new EvidenceSourceError("temporary", "timeout"));
          }, timeoutMs);
        });
        const entries = (await Promise.race([source.collect({ monthKey, startAt, cutoffAt, scopes, now, timeoutMs }), limit])).filter((entry) => scopes.includes(entry.scope));
        for (const entry of entries.slice(0, MAX_ITEMS)) if (!found.has(evidenceId(entry))) found.set(evidenceId(entry), entry);
        const usable = entries.filter((entry) => classifyEvidence(entry, startMs, cutoffMs) === "usable").length;
        record(usable ? "ok" : "empty", usable);
        return;
      } catch (error) {
        const outcome = outcomeOf(error);
        record(outcome);
        if (outcome !== "temporary") return;
        if (attempt < MAX_TRIES && remaining() > 500) await wait(400);
      } finally {
        clearTimeout(timer);
      }
    }
  };
  for (const role of ["primary", "backup"]) {
    for (const source of input.sources.filter((entry) => entry.role === role)) {
      const done = (scope) => role === "backup" || attempts.some((entry) => entry.source === source.name && entry.outcome === "ok" && entry.scopes.includes(scope));
      const scopes = source.scopes.filter((scope) => !covered(scope) || !done(scope));
      if (scopes.length) await run(source, scopes);
    }
  }
  return { raw: [...found.values()].slice(0, MAX_ITEMS), attempts: attempts.slice(-MAX_ATTEMPTS), changed: `${found.size}|${attempts.length}` !== before };
}
async function refreshEvidence(monthKey, period, dependencies) {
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
    transaction.create(ref.collection("history").doc(`v${String(version).padStart(5, "0")}`), next);
    return true;
  });
  return written ? { version, raw: result.raw, attempts: result.attempts } : readEvidence(monthKey, period, db);
}
async function request(url, timeoutMs, init = {}) {
  let response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(Math.max(1, Math.min(timeoutMs, REQUEST_TIMEOUT_MS))) });
  } catch {
    throw new EvidenceSourceError("temporary", "\u9023\u7DDA\u5931\u6557\u6216\u903E\u6642");
  }
  if (response.status === 429) throw new EvidenceSourceError("quota", "HTTP 429");
  if (response.status >= 500 || response.status === 408) throw new EvidenceSourceError("temporary", `HTTP ${response.status}`);
  if (!response.ok) throw new EvidenceSourceError("failed", `HTTP ${response.status}`);
  return response;
}
function endOfWeekdayAfter(date, count) {
  let day = date;
  for (let passed = 0; passed < count; ) {
    day = shiftDate(day, 1);
    if (![0, 6].includes((/* @__PURE__ */ new Date(`${day}T00:00:00Z`)).getUTCDay())) passed += 1;
  }
  return `${day}T23:59:00Z`;
}
const dailyRelease = (date) => endOfWeekdayAfter(date, 2);
const weeklyRelease = (date) => {
  const weekday = (/* @__PURE__ */ new Date(`${date}T00:00:00Z`)).getUTCDay();
  return `${shiftDate(date, 9 - weekday)}T23:59:00Z`;
};
const TREASURY = "\u7F8E\u570B\u806F\u90A6\u5132\u5099\u5C40\u6BCF\u65E5\u5229\u7387\uFF0C\u7D93\u8056\u8DEF\u6613\u65AF\u806F\u90A6\u5132\u5099\u9280\u884C\u8CC7\u6599\u5EAB";
const FX = "\u7F8E\u570B\u806F\u90A6\u5132\u5099\u5C40\u6BCF\u9031\u532F\u7387\uFF0C\u7D93\u8056\u8DEF\u6613\u65AF\u806F\u90A6\u5132\u5099\u9280\u884C\u8CC7\u6599\u5EAB";
const FRED_SERIES = [
  { id: "DGS10", scope: "rates_growth", title: "\u7F8E\u570B\u5341\u5E74\u671F\u570B\u50B5\u6536\u76CA\u7387", unit: "%", publisher: TREASURY, release: dailyRelease },
  { id: "DGS2", scope: "rates_growth", title: "\u7F8E\u570B\u5169\u5E74\u671F\u570B\u50B5\u6536\u76CA\u7387", unit: "%", publisher: TREASURY, release: dailyRelease },
  { id: "DFF", scope: "rates_growth", title: "\u7F8E\u570B\u806F\u90A6\u57FA\u91D1\u6709\u6548\u5229\u7387", unit: "%", publisher: TREASURY, release: dailyRelease },
  { id: "DEXHKUS", scope: "fx_flows", title: "\u7F8E\u5143\u514C\u6E2F\u5143\u532F\u7387", unit: "\u6E2F\u5143", publisher: FX, release: weeklyRelease },
  { id: "DEXJPUS", scope: "fx_flows", title: "\u7F8E\u5143\u514C\u65E5\u5713\u532F\u7387", unit: "\u65E5\u5713", publisher: FX, release: weeklyRelease }
];
function toSeriesEvidence(series, csv, period, retrievedAt) {
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  if (header.split(",")[1]?.trim() !== series.id) throw new EvidenceSourceError("failed", "\u4F86\u6E90\u6C92\u6709\u56DE\u50B3\u6240\u8981\u6C42\u7684\u7CFB\u5217");
  const cutoff = parseInstant(period.cutoffAt);
  const points = lines.map((line) => line.split(",")).flatMap(([date, value]) => /^\d{4}-\d{2}-\d{2}$/.test(date) && /^-?\d+(?:\.\d+)?$/.test(value ?? "") ? [{ date, value, publishedAt: series.release(date) }] : []);
  const monthStart = hongKongDate(parseInstant(period.startAt));
  const monthEnd = hongKongDate(cutoff - 1);
  const known = points.filter((point) => parseInstant(point.publishedAt) < cutoff);
  const previous = known.filter((point) => point.date < monthStart).at(-1);
  const current = known.filter((point) => point.date >= monthStart).at(-1);
  const later = points.filter((point) => point.date <= monthEnd && parseInstant(point.publishedAt) >= cutoff && parseInstant(point.publishedAt) <= parseInstant(retrievedAt)).at(-1);
  return [current && { ...current, previous: previous?.value ?? null }, later && { ...later, previous: current?.value ?? null }].flatMap((point) => point ? [{
    scope: series.scope,
    title: series.title,
    period: point.date,
    publishedAt: point.publishedAt,
    publicationBasis: "release_schedule",
    value: point.value,
    previous: point.previous,
    unit: series.unit,
    sourceName: series.publisher,
    sourceUrl: `https://fred.stlouisfed.org/series/${series.id}`,
    retrievedAt
  }] : []);
}
const fredSource = (scope) => ({
  name: scope === "rates_growth" ? "\u806F\u5132\u5C40\u5229\u7387\u8CC7\u6599\u5EAB" : "\u806F\u5132\u5C40\u532F\u7387\u8CC7\u6599\u5EAB",
  role: "primary",
  scopes: [scope],
  async collect({ startAt, cutoffAt, now, timeoutMs }) {
    const [from, to] = [shiftDate(hongKongDate(parseInstant(startAt)), -14), hongKongDate(parseInstant(cutoffAt) - 1)];
    const results = await Promise.allSettled(FRED_SERIES.filter((series) => series.scope === scope).map(async (series) => {
      const response = await request(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${series.id}&cosd=${from}&coed=${to}`, timeoutMs, { headers: { Accept: "text/csv", "User-Agent": CLIENT_NAME } });
      return toSeriesEvidence(series, await response.text(), { startAt, cutoffAt }, new Date(now()).toISOString());
    }));
    const entries = results.flatMap((result) => result.status === "fulfilled" ? result.value : []);
    if (!entries.length) {
      const failed = results.find((result) => result.status === "rejected");
      if (failed) throw failed.reason;
    }
    return entries;
  }
});
const VINTAGE_SERIES = [
  { id: "CPIAUCSL", title: "\u7F8E\u570B\u6D88\u8CBB\u7269\u50F9\u6307\u6578\uFF08\u7D93\u5B63\u7BC0\u8ABF\u6574\uFF09", unit: "\u9EDE", publisher: "\u7F8E\u570B\u52DE\u5DE5\u7D71\u8A08\u5C40\uFF0C\u7D93\u8056\u8DEF\u6613\u65AF\u806F\u90A6\u5132\u5099\u9280\u884C\u6B77\u53F2\u7248\u672C\u8CC7\u6599\u5EAB" },
  { id: "UNRATE", title: "\u7F8E\u570B\u5931\u696D\u7387", unit: "%", publisher: "\u7F8E\u570B\u52DE\u5DE5\u7D71\u8A08\u5C40\uFF0C\u7D93\u8056\u8DEF\u6613\u65AF\u806F\u90A6\u5132\u5099\u9280\u884C\u6B77\u53F2\u7248\u672C\u8CC7\u6599\u5EAB" },
  { id: "PAYEMS", title: "\u7F8E\u570B\u975E\u8FB2\u696D\u5C31\u696D\u4EBA\u6578", unit: "\u5343\u4EBA", publisher: "\u7F8E\u570B\u52DE\u5DE5\u7D71\u8A08\u5C40\uFF0C\u7D93\u8056\u8DEF\u6613\u65AF\u806F\u90A6\u5132\u5099\u9280\u884C\u6B77\u53F2\u7248\u672C\u8CC7\u6599\u5EAB" },
  { id: "A191RL1Q225SBEA", title: "\u7F8E\u570B\u5BE6\u8CEA\u570B\u5167\u751F\u7522\u7E3D\u503C\u6309\u5B63\u5E74\u7387", unit: "%", publisher: "\u7F8E\u570B\u7D93\u6FDF\u5206\u6790\u5C40\uFF0C\u7D93\u8056\u8DEF\u6613\u65AF\u806F\u90A6\u5132\u5099\u9280\u884C\u6B77\u53F2\u7248\u672C\u8CC7\u6599\u5EAB" }
];
const VINTAGES_PER_REQUEST = 12;
const LATER_DAYS = 24;
function parseVintages(id, dates, csv) {
  const [header, ...lines] = csv.trim().split(/\r?\n/).map((line) => line.split(",").map((cell) => cell.trim()));
  if (dates.some((date, index) => header[index + 1] !== `${id}_${date.replaceAll("-", "")}`)) throw new EvidenceSourceError("failed", "\u4F86\u6E90\u6C92\u6709\u56DE\u50B3\u6240\u8981\u6C42\u7684\u6B77\u53F2\u7248\u672C");
  return new Map(dates.map((date, index) => [date, lines.flatMap((cells) => /^\d{4}-\d{2}-\d{2}$/.test(cells[0]) && /^-?\d+(?:\.\d+)?$/.test(cells[index + 1] ?? "") ? [{ period: cells[0], value: cells[index + 1] }] : [])]));
}
const daysBetween = (from, to) => {
  const days = [];
  for (let day = from; day <= to; day = shiftDate(day, 1)) days.push(day);
  return days;
};
async function readVintageEvidence(series, period, retrievedAt, read) {
  const baseline = shiftDate(hongKongDate(parseInstant(period.startAt)), -1);
  const safe = shiftDate(hongKongDate(parseInstant(period.cutoffAt)), -2);
  const today = new Date(parseInstant(retrievedAt)).toISOString().slice(0, 10);
  const end = [shiftDate(safe, LATER_DAYS), shiftDate(today, -1)].sort()[0];
  if (end < safe) return [];
  const edges = await read(series.id, [.../* @__PURE__ */ new Set([baseline, safe, end])]);
  const latest = (points) => ({ current: points?.at(-1), previous: points?.at(-2)?.value ?? null });
  const same = (left, right) => {
    const [a, b] = [latest(left).current, latest(right).current];
    return a?.period === b?.period && a?.value === b?.value;
  };
  const change = async (from, to) => {
    const { current, previous } = latest(edges.get(to));
    if (!current || same(edges.get(from), edges.get(to))) return [];
    const days = daysBetween(shiftDate(from, 1), to);
    const chunks = Array.from({ length: Math.ceil(days.length / VINTAGES_PER_REQUEST) }, (_, index) => days.slice(index * VINTAGES_PER_REQUEST, (index + 1) * VINTAGES_PER_REQUEST));
    const versions = new Map((await Promise.all(chunks.map((chunk) => read(series.id, chunk)))).flatMap((entries) => [...entries]));
    let published = null;
    for (const day of [...days].reverse()) {
      if (!same(versions.get(day), edges.get(to))) break;
      published = day;
    }
    if (!published) return [];
    return [{ scope: "rates_growth", title: series.title, period: current.period, publishedAt: published, publicationBasis: "vintage_date", value: current.value, previous, unit: series.unit, sourceName: series.publisher, sourceUrl: `https://alfred.stlouisfed.org/series?seid=${series.id}`, retrievedAt }];
  };
  return (await Promise.all([change(baseline, safe), ...end > safe ? [change(safe, end)] : []])).flat();
}
const vintageSource = {
  name: "\u806F\u5132\u5C40\u7D71\u8A08\u6B77\u53F2\u7248\u672C\u8CC7\u6599\u5EAB",
  role: "primary",
  scopes: ["rates_growth"],
  async collect({ startAt, cutoffAt, now, timeoutMs }) {
    const from = shiftDate(hongKongDate(parseInstant(startAt)), -400);
    const read = async (id, dates) => {
      const each = (value) => dates.map(() => value).join(",");
      const response = await request(`https://alfred.stlouisfed.org/graph/alfredgraph.csv?id=${each(id)}&vintage_date=${dates.join(",")}&cosd=${each(from)}&coed=${each(dates.at(-1))}`, timeoutMs, { headers: { Accept: "text/csv", "User-Agent": CLIENT_NAME } });
      return parseVintages(id, dates, await response.text());
    };
    const results = await Promise.allSettled(VINTAGE_SERIES.map((series) => readVintageEvidence(series, { startAt, cutoffAt }, new Date(now()).toISOString(), read)));
    const entries = results.flatMap((result) => result.status === "fulfilled" ? result.value : []);
    if (!entries.length) {
      const failed = results.find((result) => result.status === "rejected");
      if (failed) throw failed.reason;
    }
    return entries;
  }
};
const aiCycleSource = (db) => ({
  name: "\u4EBA\u5DE5\u667A\u80FD\u9031\u671F\u76E3\u5BDF\u7D00\u9304",
  role: "primary",
  scopes: ["ai"],
  async collect({ now }) {
    const json = (await reportPortfolioRef(db).collection("aiCycle").doc("latest").get()).data()?.signalJson;
    if (typeof json !== "string") return [];
    let signal;
    try {
      signal = parseAiCycleSignal(JSON.parse(json));
    } catch {
      throw new EvidenceSourceError("failed", "\u9031\u671F\u8A0A\u865F\u7121\u6548");
    }
    const base = { scope: "ai", period: signal.as_of_date, publishedAt: signal.generated_at, publicationBasis: "internal_record", previous: null, sourceName: "\u4EBA\u5DE5\u667A\u80FD\u9031\u671F\u76E3\u5BDF\u7CFB\u7D71", sourceUrl: null, retrievedAt: new Date(now()).toISOString() };
    return [["\u4EBA\u5DE5\u667A\u80FD\u8B8A\u73FE\u6307\u6578", signal.ami.score], ["\u4EBA\u5DE5\u667A\u80FD\u6CE1\u6CAB\u98A8\u96AA\u6307\u6578", signal.abri.score]].flatMap(([title, score]) => typeof score === "number" && Number.isFinite(score) ? [{ ...base, title, value: String(Number(score.toFixed(2))), unit: "\u5206" }] : []);
  }
});
const PUBLISHERS = {
  "federalreserve.gov": "\u7F8E\u570B\u806F\u90A6\u5132\u5099\u5C40",
  "bls.gov": "\u7F8E\u570B\u52DE\u5DE5\u7D71\u8A08\u5C40",
  "bea.gov": "\u7F8E\u570B\u7D93\u6FDF\u5206\u6790\u5C40",
  "treasury.gov": "\u7F8E\u570B\u8CA1\u653F\u90E8",
  "sec.gov": "\u7F8E\u570B\u8B49\u5238\u4EA4\u6613\u59D4\u54E1\u6703",
  "hkma.gov.hk": "\u9999\u6E2F\u91D1\u878D\u7BA1\u7406\u5C40",
  "info.gov.hk": "\u9999\u6E2F\u653F\u5E9C\u65B0\u805E\u516C\u5831",
  "censtatd.gov.hk": "\u9999\u6E2F\u653F\u5E9C\u7D71\u8A08\u8655",
  "boj.or.jp": "\u65E5\u672C\u592E\u884C",
  "ecb.europa.eu": "\u6B50\u6D32\u4E2D\u592E\u9280\u884C",
  "imf.org": "\u570B\u969B\u8CA8\u5E63\u57FA\u91D1\u7D44\u7E54",
  "nvidianews.nvidia.com": "\u8F1D\u9054\u65B0\u805E\u5BA4",
  "news.microsoft.com": "\u5FAE\u8EDF\u65B0\u805E\u5BA4",
  "abc.xyz": "Alphabet \u6295\u8CC7\u8005\u95DC\u4FC2",
  "investor.atmeta.com": "Meta \u6295\u8CC7\u8005\u95DC\u4FC2",
  "ir.aboutamazon.com": "\u4E9E\u99AC\u905C\u6295\u8CC7\u8005\u95DC\u4FC2"
};
const publisherOf = (value) => {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.port || url.username) return null;
    return Object.entries(PUBLISHERS).find(([domain]) => url.hostname === domain || url.hostname.endsWith(`.${domain}`))?.[1] ?? null;
  } catch {
    return null;
  }
};
const decode = (text) => text.replace(/<[^>]+>/g, " ").replace(/&#(\d+);/g, (_all, code) => String.fromCodePoint(Number(code) <= 1114111 ? Number(code) : 32)).replace(/&quot;/g, '"').replace(/&#x27;|&apos;/g, "'").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
function readPublication(html) {
  const meta = (names) => {
    for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) if (new RegExp(`(?:name|property|itemprop)\\s*=\\s*["'](?:${names})["']`, "i").test(tag)) {
      const content = /content\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
      if (content) return content[1] ?? content[2];
    }
    return null;
  };
  const raw = (meta("article:published_time|datePublished|dc\\.date\\.issued|dcterms\\.issued|publishdate|publish-date|pubdate") ?? /"datePublished"\s*:\s*"([^"]+)"/i.exec(html)?.[1] ?? "").trim();
  const publishedAt = publicationRange(raw) ? raw : /^\d{4}-\d{2}-\d{2}(?=[T ])/.exec(raw)?.[0] ?? null;
  const title = plainText(decode(meta("og:title") ?? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? ""), 160);
  return title && publishedAt && publicationRange(publishedAt) ? { title, publishedAt } : null;
}
const TOPICS = {
  rates_growth: "\u5229\u7387\u6C7A\u5B9A\u3001\u901A\u8139\u3001\u5C31\u696D\u53CA\u7D93\u6FDF\u589E\u9577\u7684\u5B98\u65B9\u516C\u4F48",
  fx_flows: "\u7F8E\u5143\u3001\u4E3B\u8981\u8CA8\u5E63\u532F\u7387\u653F\u7B56\u53CA\u8CC7\u91D1\u6D41\u7684\u5B98\u65B9\u516C\u4F48",
  ai: "\u5927\u578B\u79D1\u6280\u516C\u53F8\u7684\u4EBA\u5DE5\u667A\u80FD\u8CC7\u672C\u958B\u652F\u3001\u6536\u5165\u53CA\u6676\u7247\u9700\u6C42\u7684\u516C\u53F8\u516C\u4F48",
  crypto: "\u52A0\u5BC6\u8CC7\u7522\u7684\u76E3\u7BA1\u6C7A\u5B9A\u53CA\u73FE\u8CA8\u57FA\u91D1\u7684\u5B98\u65B9\u516C\u4F48"
};
const searchPrompt = (request2) => [
  `\u8ACB\u4F7F\u7528\u641C\u5C0B\uFF0C\u627E\u51FA\u5728 ${request2.startAt} \u81F3 ${request2.cutoffAt} \u4E4B\u524D\uFF08\u4E0D\u5305\u62EC\u8A72\u523B\uFF09\u9996\u6B21\u516C\u4F48\u7684\u5B98\u65B9\u6216\u516C\u53F8\u539F\u59CB\u6587\u4EF6\u3002`,
  "\u6BCF\u500B\u4E3B\u984C\u6700\u591A\u4E09\u9805\uFF0C\u53EA\u63A5\u53D7\u4E0B\u5217\u7DB2\u57DF\u7684\u539F\u59CB\u516C\u4F48\u9801\u9762\uFF0C\u4E0D\u63A5\u53D7\u65B0\u805E\u8F49\u8F09\uFF1A",
  Object.keys(PUBLISHERS).join("\u3001"),
  "\u4E3B\u984C\uFF1A",
  ...request2.scopes.map((scope) => `- ${scope}\uFF1A${TOPICS[scope]}`),
  '\u53EA\u8F38\u51FA JSON \u9663\u5217\uFF0C\u6BCF\u9805\u70BA {"scope":"\u4E3B\u984C\u4EE3\u78BC","url":"\u539F\u59CB\u516C\u4F48\u9801\u9762\u7DB2\u5740"}\uFF0C\u4E0D\u8981\u8F38\u51FA\u5176\u4ED6\u6587\u5B57\u3002\u627E\u4E0D\u5230\u4FBF\u8F38\u51FA []\u3002'
].join("\n");
async function geminiSearch(prompt, range, timeoutMs) {
  const key = process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim();
  if (!key) throw new EvidenceSourceError("failed", "\u6C92\u6709\u641C\u5C0B\u6191\u8B49");
  const model = process.env.GROUNDED_GEMINI_MODEL?.trim() || "gemini-2.5-flash";
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], tools: [{ googleSearch: { timeRangeFilter: range } }] })
  });
  if (!response.ok) throw new EvidenceSourceError(response.status === 429 ? "quota" : response.status >= 500 ? "temporary" : "failed", `HTTP ${response.status}`);
  const payload = await response.json();
  return payload.candidates?.[0]?.content?.parts?.map((part) => part.text ?? "").join("") ?? "";
}
async function readPage(url, timeoutMs) {
  let target = url;
  for (let hop = 0; hop < 4; hop += 1) {
    if (!publisherOf(target)) return null;
    const response = await fetch(target, { redirect: "manual", headers: { Accept: "text/html", "User-Agent": CLIENT_NAME }, signal: AbortSignal.timeout(Math.max(1, Math.min(timeoutMs, REQUEST_TIMEOUT_MS))) });
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      target = new URL(location, target).href;
      continue;
    }
    if (!response.ok || !/html/i.test(response.headers.get("content-type") ?? "")) return null;
    return { url: target, html: (await response.text()).slice(0, 15e5) };
  }
  return null;
}
const searchSource = (search = geminiSearch, page = readPage) => ({
  name: "\u9650\u5B9A\u65E5\u671F\u7684\u516C\u958B\u641C\u5C0B",
  role: "backup",
  scopes: MACRO_SCOPES,
  async collect({ scopes, startAt, cutoffAt, now, timeoutMs }) {
    const range = { startTime: new Date(parseInstant(startAt)).toISOString(), endTime: new Date(parseInstant(cutoffAt)).toISOString() };
    const answer = await search(searchPrompt({ scopes, startAt, cutoffAt }), range, Math.floor(timeoutMs * 0.7));
    let listed;
    try {
      listed = JSON.parse(/\[[\s\S]*\]/.exec(answer)?.[0] ?? "[]");
    } catch {
      throw new EvidenceSourceError("failed", "\u641C\u5C0B\u56DE\u8986\u683C\u5F0F\u7121\u6548");
    }
    const chosen = (Array.isArray(listed) ? listed : []).filter((entry) => scopes.includes(entry?.scope) && typeof entry.url === "string" && publisherOf(entry.url) !== null).slice(0, 12);
    const entries = await Promise.all(chosen.map(async (entry) => {
      try {
        const document = await page(entry.url, Math.floor(timeoutMs * 0.3));
        const publication = document && readPublication(document.html);
        if (!document || !publication || !publisherOf(document.url)) return [];
        return [{ scope: entry.scope, ...publication, period: null, publicationBasis: parseInstant(publication.publishedAt) === null ? "stated_date" : "stated_time", value: null, previous: null, unit: null, sourceName: publisherOf(document.url), sourceUrl: document.url, retrievedAt: new Date(now()).toISOString() }];
      } catch {
        return [];
      }
    }));
    return entries.flat();
  }
});
function publicEvidenceSources(db) {
  return [fredSource("rates_growth"), fredSource("fx_flows"), aiCycleSource(db), vintageSource, ...isPaidSearchEnabled() && (process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim()) ? [searchSource()] : []];
}
export {
  EvidenceSourceError,
  FRED_SERIES,
  VINTAGE_SERIES,
  collectEvidence,
  isMacroEvidenceEnabled,
  isPaidSearchEnabled,
  parseVintages,
  publicEvidenceSources,
  readEvidence,
  readPublication,
  readVintageEvidence,
  refreshEvidence,
  searchPrompt,
  searchSource,
  toSeriesEvidence
};
