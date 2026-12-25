import { normalizeCurrencyCode } from "../currency.js";
import {
  absolute,
  decimal,
  divide,
  multiply,
  ONE,
  parseDecimal,
  sum,
  toText,
  ZERO
} from "./decimal.js";
import { DAY_MS, hongKongDate, MINUTE_MS, parseInstant, toHongKongIso } from "./period.js";
const ALIGNMENT_TOLERANCE_MS = 5 * MINUTE_MS;
const CONTINUOUS_PRICE_MAX_AGE_MS = 60 * MINUTE_MS;
const CLOSING_AUCTION_MINUTES = 30;
const LAST_CLOSE_MAX_AGE_MS = 10 * DAY_MS;
const MONEY_TOLERANCE = decimal("0.01");
function normalizeFxRates(rates) {
  const table = { HKD: ONE };
  for (const [currency, value] of Object.entries(rates ?? {})) {
    const code = normalizeCurrencyCode(currency);
    const rate = parseDecimal(value);
    if (code !== "HKD" && rate !== null && rate > ZERO) table[code] = rate;
  }
  return table;
}
function convertStrict(amount, from, to, rates) {
  const source = normalizeCurrencyCode(from);
  const target = normalizeCurrencyCode(to);
  if (source === target) return { ok: true, value: amount };
  const sourceRate = rates[source];
  const targetRate = rates[target];
  if (sourceRate === void 0 || targetRate === void 0) return { ok: false, reason: "fx_missing" };
  return { ok: true, value: divide(multiply(amount, sourceRate), targetRate) };
}
const marketLabels = { HKD: "\u9999\u6E2F\u5E02\u5834", USD: "\u7F8E\u570B\u5E02\u5834", JPY: "\u65E5\u672C\u5E02\u5834" };
function marketOf(row, currency) {
  if (row.assetType === "crypto") return "\u5168\u5929\u5019\u8CC7\u7522";
  return marketLabels[currency] ?? `${currency} \u5E02\u5834`;
}
const SESSIONS = {
  \u9999\u6E2F\u5E02\u5834: { zone: "Asia/Hong_Kong", open: 9 * 60 + 30, close: 16 * 60 },
  \u7F8E\u570B\u5E02\u5834: { zone: "America/New_York", open: 9 * 60 + 30, close: 16 * 60 },
  \u65E5\u672C\u5E02\u5834: { zone: "Asia/Tokyo", open: 9 * 60, close: 15 * 60 + 30 }
};
function localTime(zone, instantMs) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(instantMs).map((part) => [part.type, part.value]));
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: parts.weekday,
    weekend: ["Sat", "Sun"].includes(parts.weekday),
    minutes: Number(parts.hour) * 60 + Number(parts.minute)
  };
}
function latestSession(market, instantMs) {
  const session = SESSIONS[market];
  if (!session) return null;
  const now = localTime(session.zone, instantMs);
  if (!now.weekend && now.minutes >= session.open) return { date: now.date, open: now.minutes < session.close };
  for (let days = 1; days <= 4; days += 1) {
    const earlier = localTime(session.zone, instantMs - days * DAY_MS);
    if (!earlier.weekend) return { date: earlier.date, open: false };
  }
  return null;
}
function latestFxTime(instantMs) {
  const closed = (at2) => {
    const { weekday, minutes } = localTime("America/New_York", at2);
    return weekday === "Sat" || weekday === "Fri" && minutes >= 17 * 60 || weekday === "Sun" && minutes < 17 * 60;
  };
  let at = instantMs;
  while (closed(at)) at -= 15 * MINUTE_MS;
  return at;
}
function priceTimeProblem(row, market, boundaryMs) {
  return quoteTiming(row, market, boundaryMs).problem;
}
function closeInstant(market, date) {
  const session = SESSIONS[market];
  const base = Date.parse(`${date}T00:00:00Z`);
  if (!session || !Number.isFinite(base)) return null;
  const guess = base + session.close * MINUTE_MS;
  const shown = localTime(session.zone, guess);
  return guess - (Date.parse(`${shown.date}T00:00:00Z`) + shown.minutes * MINUTE_MS - guess);
}
function quoteTiming(row, market, boundaryMs) {
  const time = parseInstant(row.priceAsOf);
  const fail = (problem, nearClose = false) => ({ problem, effectiveMs: time, nearClose });
  const pass = (effectiveMs = time) => ({ problem: null, effectiveMs, nearClose: false });
  if (time === null) return fail("price_time_unknown");
  const evidence = row.priceEvidence ?? null;
  const until = evidence?.coversUntil ? parseInstant(evidence.coversUntil) : time;
  if (until === null) return fail("price_time_unknown");
  if (Math.max(time, until) > boundaryMs) return fail("price_after_boundary");
  const age = boundaryMs - time;
  if (market === "\u5168\u5929\u5019\u8CC7\u7522") return age > CONTINUOUS_PRICE_MAX_AGE_MS ? fail("price_time_off_boundary") : pass();
  const session = SESSIONS[market];
  const expected = latestSession(market, boundaryMs);
  if (!session || !expected) return fail("market_hours_unknown");
  const proven = evidence?.lastSessionDate ?? null;
  const sessionDate = proven !== null && proven <= expected.date ? proven : expected.date;
  const quoted = localTime(session.zone, time);
  if (quoted.date < sessionDate || age > LAST_CLOSE_MAX_AGE_MS) return fail("price_time_off_boundary");
  const open = expected.open && sessionDate === expected.date;
  if (evidence && proven === sessionDate && evidence.basis === (open ? "last_trade" : "last_close")) return pass(open ? time : Math.min(time, closeInstant(market, sessionDate)));
  if (open) return age <= CONTINUOUS_PRICE_MAX_AGE_MS ? pass() : fail("price_time_off_boundary");
  if (quoted.date > sessionDate || quoted.minutes > session.close + CLOSING_AUCTION_MINUTES) return fail("close_not_proven");
  return quoted.minutes + 60 >= session.close ? fail("close_not_proven", true) : fail("price_time_off_boundary");
}
function fxTimeProblem(asOf, boundaryMs) {
  const time = parseInstant(asOf);
  if (time === null) return "fx_time_unknown";
  if (time > boundaryMs) return "fx_after_boundary";
  return latestFxTime(boundaryMs) - time > CONTINUOUS_PRICE_MAX_AGE_MS ? "fx_time_off_boundary" : null;
}
const isListed = (assetType) => assetType === "stock" || assetType === "etf";
const codeOf = (row) => `${(row.ticker || row.name).trim().toUpperCase()}${row.instrumentId ? `#${row.instrumentId}` : ""}`;
function isBorrowing(row) {
  return row.isLiability === true || row.assetId === "crypto_liabilities" || row.ticker === "CRYPTO-DEBT";
}
function valueSnapshot(snapshot, boundaryMs, label) {
  const issues = [];
  const issue = (code, area, severity, message, extra = {}) => issues.push({ code, area, severity, message: `${label}\uFF1A${message}`, date: snapshot.date, source: snapshot.id, ...extra });
  const rates = normalizeFxRates(snapshot.fxRates);
  const hasSavedRates = Boolean(snapshot.fxRates && Object.keys(snapshot.fxRates).length);
  const rows = [];
  for (const row of snapshot.holdings) {
    const currency = normalizeCurrencyCode(row.currency || "");
    const quantity = parseDecimal(row.quantity);
    const price = parseDecimal(row.price);
    let stored = parseDecimal(row.marketValueHKD);
    const name = row.name || row.ticker || "\u672A\u547D\u540D\u8CC7\u7522";
    const invalidPrice = price === null || price < ZERO && row.assetType !== "cash" && !isBorrowing(row);
    if (quantity === null || invalidPrice) {
      issue("price_missing", "valuation", "blocking", `${name} \u7F3A\u5C11\u6709\u6548\u6578\u91CF\u6216\u50F9\u683C\uFF0C\u672A\u80FD\u4F30\u503C\u3002`, { accountSource: row.accountSource });
      rows.push({ row, currency, quantity: quantity ?? ZERO, price: null, local: ZERO, hkd: null });
      continue;
    }
    if (price === ZERO && quantity !== ZERO && row.assetType !== "cash" && !isBorrowing(row)) {
      issue("price_zero", "valuation", "blocking", `${name} \u7684\u4FDD\u5B58\u50F9\u683C\u70BA\u96F6\uFF0C\u672A\u80FD\u5206\u8FA8\u662F\u7F3A\u50F9\u9084\u662F\u771F\u6B63\u6B78\u96F6\uFF0C\u672A\u80FD\u4F30\u503C\u3002`, { accountSource: row.accountSource });
      rows.push({ row, currency, quantity, price: null, local: ZERO, hkd: null });
      continue;
    }
    let local = multiply(quantity, price);
    if (isBorrowing(row) && local > ZERO) {
      local = -local;
      if (stored !== null && stored > ZERO) stored = -stored;
      issue("liability_sign", "valuation", "review", `${name} \u6A19\u660E\u70BA\u8CA0\u50B5\uFF0C\u4F46\u4EE5\u6B63\u6578\u4FDD\u5B58\uFF1B\u73FE\u5217\u70BA\u8CA0\u50B5\uFF0C\u4E0D\u8A08\u5165\u8CC7\u7522\u3002`, { accountSource: row.accountSource });
    }
    const converted = convertStrict(local, currency, "HKD", rates);
    let hkd = null;
    if (converted.ok) {
      hkd = converted.value;
      if (stored !== null && absolute(stored - hkd) > MONEY_TOLERANCE) {
        issue(
          "stored_value_mismatch",
          "valuation",
          "review",
          `${name} \u6309\u4FDD\u5B58\u532F\u7387\u91CD\u7B97\u7684\u6E2F\u5143\u503C\u8207\u5FEB\u7167\u6240\u5B58\u4E0D\u540C\uFF0C\u672C\u5831\u544A\u63A1\u7528\u91CD\u7B97\u503C\u3002`,
          { accountSource: row.accountSource, amountHKD: toText(hkd - stored) }
        );
      }
    } else if (stored !== null && !(currency !== "HKD" && local !== ZERO && absolute(stored - local) <= MONEY_TOLERANCE)) {
      hkd = stored;
      issue("fx_not_saved", "fx", "info", `${name} \u7684 ${currency} \u532F\u7387\u6B77\u53F2\u672A\u4FDD\u5B58\uFF0C\u63A1\u7528\u5FEB\u7167\u7576\u6642\u5DF2\u5B58\u7684\u6E2F\u5143\u503C\u3002`, { accountSource: row.accountSource });
    } else {
      issue("fx_missing", "fx", "blocking", `${name} \u7F3A\u5C11 ${currency || "\u4E0D\u660E\u5E63\u7A2E"} \u532F\u7387\uFF0C\u7121\u6CD5\u63DB\u7B97\u70BA\u6E2F\u5143\u3002`, { accountSource: row.accountSource });
    }
    rows.push({ row, currency, quantity, price, local, hkd });
  }
  if (!hasSavedRates) issue("fx_rates_not_saved", "fx", "info", "\u5FEB\u7167\u6C92\u6709\u4FDD\u5B58\u532F\u7387\uFF0C\u7F8E\u5143\u53CA\u65E5\u5713\u6AA2\u8996\u53EF\u80FD\u7121\u6CD5\u63DB\u7B97\u3002");
  const missingCount = snapshot.missingAssetCount ?? 0;
  if (missingCount > 0) issue("assets_missing", "valuation", "blocking", `\u5FEB\u7167\u8A18\u9304\u6709 ${missingCount} \u9805\u8CC7\u7522\u7F3A\u5C11\u50F9\u683C\u3002`);
  if ((snapshot.fallbackAssetCount ?? 0) > 0) {
    issue("assets_fallback", "valuation", "review", `\u5FEB\u7167\u6709 ${snapshot.fallbackAssetCount} \u9805\u8CC7\u7522\u6CBF\u7528\u8F03\u820A\u50F9\u683C\u3002`);
  }
  if (rows.length === 0) issue("snapshot_empty", "valuation", "blocking", "\u5FEB\u7167\u6C92\u6709\u4EFB\u4F55\u6301\u5009\uFF0C\u4E0D\u80FD\u8996\u70BA\u8CC7\u7522\u70BA\u96F6\u3002");
  const valued = rows.filter((entry) => entry.hkd !== null);
  const complete = rows.length > 0 && valued.length === rows.length && missingCount === 0;
  const positives = valued.filter((entry) => entry.hkd >= ZERO);
  const negatives = valued.filter((entry) => entry.hkd < ZERO);
  const assets = sum(positives.map((entry) => entry.hkd));
  const kindOf = (entry) => isBorrowing(entry.row) ? "borrowing" : entry.row.assetType === "cash" ? "negative_cash" : "other_negative";
  const liabilityOf = (kind) => sum(negatives.filter((entry) => kindOf(entry) === kind).map((entry) => -entry.hkd));
  const borrowing = liabilityOf("borrowing");
  const negativeCash = liabilityOf("negative_cash");
  const otherNegative = liabilityOf("other_negative");
  const liabilityTotal = borrowing + negativeCash + otherNegative;
  const net = complete ? assets - liabilityTotal : null;
  const storedTotal = parseDecimal(snapshot.storedTotalHKD);
  if (net !== null && storedTotal !== null && absolute(storedTotal - net) > MONEY_TOLERANCE * BigInt(Math.max(1, rows.length))) {
    issue("stored_total_mismatch", "valuation", "review", "\u9010\u9805\u52A0\u7E3D\u8207\u5FEB\u7167\u6240\u5B58\u7E3D\u503C\u4E0D\u540C\uFF0C\u672C\u5831\u544A\u63A1\u7528\u9010\u9805\u52A0\u7E3D\u3002", { amountHKD: toText(net - storedTotal) });
  }
  const listedTypes = /* @__PURE__ */ new Map();
  const conflicts = /* @__PURE__ */ new Map();
  const listedKey = (entry) => `${codeOf(entry.row)}|${entry.currency}`;
  for (const entry of rows.filter((item) => isListed(item.row.assetType))) {
    const key = listedKey(entry);
    const current = listedTypes.get(key);
    if (!current || (entry.hkd ?? ZERO) > (current.hkd ?? ZERO)) listedTypes.set(key, entry);
    conflicts.set(key, (conflicts.get(key) ?? /* @__PURE__ */ new Set()).add(entry.row.assetType));
  }
  for (const [key, types] of conflicts) {
    if (types.size > 1) issue("asset_type_conflict", "valuation", "review", `${listedTypes.get(key).row.name} \u5728\u4E0D\u540C\u5E33\u6236\u5206\u5225\u767B\u8A18\u70BA\u80A1\u7968\u53CA\u57FA\u91D1\uFF0C\u73FE\u5408\u4F75\u70BA\u4E00\u9805\uFF0C\u8ACB\u7D71\u4E00\u985E\u578B\u3002`);
  }
  const typeOf = (entry) => isListed(entry.row.assetType) ? listedTypes.get(listedKey(entry)).row.assetType : entry.row.assetType;
  const groups = /* @__PURE__ */ new Map();
  for (const entry of rows.filter((item) => item.hkd === null || item.hkd >= ZERO)) {
    const key = [typeOf(entry), codeOf(entry.row), entry.currency].join("|");
    groups.set(key, [...groups.get(key) ?? [], entry]);
  }
  const holdings = [...groups.entries()].map(([key, entries]) => {
    const quantity = sum(entries.map((entry) => entry.quantity));
    const local = sum(entries.map((entry) => entry.local));
    const hkd = entries.every((entry) => entry.hkd !== null) ? sum(entries.map((entry) => entry.hkd)) : null;
    const accounts = /* @__PURE__ */ new Map();
    for (const entry of entries) {
      const current = accounts.get(entry.row.accountSource) ?? { quantity: ZERO, local: ZERO, hkd: ZERO };
      accounts.set(entry.row.accountSource, {
        quantity: current.quantity + entry.quantity,
        local: current.local + entry.local,
        hkd: current.hkd === null || entry.hkd === null ? null : current.hkd + entry.hkd
      });
    }
    const samePrice = entries.every((entry) => entry.price === entries[0].price);
    const price = samePrice ? entries[0].price : quantity === ZERO ? null : divide(local, quantity);
    const times = entries.map((entry) => entry.row.priceAsOf).filter((value) => Boolean(value)).sort();
    return {
      key,
      ticker: entries[0].row.ticker,
      name: entries[0].row.name,
      assetType: typeOf(entries[0]),
      currency: entries[0].currency,
      quantity: toText(quantity),
      price: price === null ? null : toText(price),
      valueLocal: toText(local),
      valueHKD: hkd === null ? null : toText(hkd),
      shareOfAssets: hkd !== null && complete && assets > ZERO ? toText(divide(hkd, assets)) : null,
      shareOfNet: hkd !== null && net !== null && net > ZERO ? toText(divide(hkd, net)) : null,
      rawRowCount: entries.length,
      priceAsOf: times[0] ?? null,
      accounts: [...accounts.entries()].map(([accountSource, value]) => ({
        accountSource,
        quantity: toText(value.quantity),
        valueLocal: toText(value.local),
        valueHKD: value.hkd === null ? null : toText(value.hkd)
      })),
      sort: hkd ?? ZERO
    };
  }).sort((left, right) => left.sort === right.sort ? left.key.localeCompare(right.key) : left.sort > right.sort ? -1 : 1).map(({ sort: _sort, ...holding }) => holding);
  const typeTotals = /* @__PURE__ */ new Map();
  for (const entry of positives) typeTotals.set(typeOf(entry), (typeTotals.get(typeOf(entry)) ?? ZERO) + entry.hkd);
  const allocation = complete && assets > ZERO ? [...typeTotals.entries()].filter(([, value]) => value > ZERO).sort(([, left], [, right]) => left > right ? -1 : left < right ? 1 : 0).map(([assetType, value]) => ({ assetType, valueHKD: toText(value), share: toText(divide(value, assets)) })) : [];
  const alignmentReasons = [];
  const valuationMs = parseInstant(snapshot.valuationAt);
  if (valuationMs === null) alignmentReasons.push("valuation_time_unknown");
  else if (Math.abs(valuationMs - boundaryMs) > ALIGNMENT_TOLERANCE_MS) alignmentReasons.push("valuation_off_boundary");
  const markets = /* @__PURE__ */ new Map();
  for (const { row, currency } of rows) {
    if (row.assetType === "cash" || isBorrowing(row)) continue;
    const market = marketOf(row, currency);
    const group = markets.get(market) ?? { times: [], unknown: 0, count: 0 };
    group.count += 1;
    const time = parseInstant(row.priceAsOf);
    if (time === null) group.unknown += 1;
    else group.times.push(time);
    markets.set(market, group);
    const problem = priceTimeProblem(row, market, boundaryMs);
    if (problem) alignmentReasons.push(problem);
    if (time !== null && valuationMs !== null && time > valuationMs) {
      issue("price_after_valuation", "valuation", "review", `${row.name || row.ticker} \u7684\u5831\u50F9\u6642\u9593\u9072\u65BC\u5FEB\u7167\u7684\u4F30\u503C\u6642\u9593\uFF0C\u8ACB\u6838\u5C0D\u8CC7\u6599\u4F86\u6E90\u3002`, { accountSource: row.accountSource });
    }
  }
  const fxAsOf = Object.fromEntries(Object.entries(snapshot.fxAsOf ?? {}).map(([currency, at]) => [normalizeCurrencyCode(currency), at]));
  for (const currency of new Set(rows.filter((entry) => entry.currency !== "HKD" && entry.local !== ZERO).map((entry) => entry.currency))) {
    const problem = fxTimeProblem(fxAsOf[currency], boundaryMs);
    if (problem) alignmentReasons.push(problem);
  }
  if (snapshot.fxSource === "default" && rows.some((entry) => entry.currency !== "HKD" && entry.local !== ZERO)) {
    alignmentReasons.push("fx_not_market");
    issue("fx_not_market", "fx", "review", "\u62CD\u651D\u6642\u672A\u80FD\u53D6\u5F97\u5E02\u5834\u532F\u7387\uFF0C\u5916\u5E63\u8CC7\u7522\u4EE5\u5167\u7F6E\u56FA\u5B9A\u532F\u7387\u63DB\u7B97\uFF0C\u6E2F\u5143\u91D1\u984D\u53EA\u5C6C\u4F30\u7B97\u3002");
  }
  if (valuationMs !== null && hongKongDate(valuationMs) !== snapshot.date) {
    alignmentReasons.push("snapshot_date_conflict");
    issue("snapshot_date_conflict", "period", "blocking", `\u5FEB\u7167\u65E5\u671F\uFF08${snapshot.date}\uFF09\u8207\u5BE6\u969B\u4F30\u503C\u6642\u9593\uFF08${toHongKongIso(valuationMs)}\uFF09\u4E0D\u7B26\u3002`);
  }
  return {
    balance: {
      snapshotId: snapshot.id,
      snapshotDate: snapshot.date,
      valuationAt: valuationMs === null ? null : toHongKongIso(valuationMs),
      boundaryAt: toHongKongIso(boundaryMs),
      offsetMinutes: valuationMs === null ? null : Math.round((valuationMs - boundaryMs) / MINUTE_MS),
      aligned: alignmentReasons.length === 0,
      alignmentReasons: [...new Set(alignmentReasons)],
      complete,
      positiveAssetsHKD: complete ? toText(assets) : null,
      borrowingHKD: complete ? toText(borrowing) : null,
      negativeCashHKD: complete ? toText(negativeCash) : null,
      otherNegativeHKD: complete ? toText(otherNegative) : null,
      liabilitiesHKD: complete ? toText(liabilityTotal) : null,
      netAssetsHKD: net === null ? null : toText(net),
      fxRates: Object.fromEntries(Object.entries(rates).map(([currency, rate]) => [currency, toText(rate)])),
      fxSource: hasSavedRates ? snapshot.fxSource ?? "unknown" : "not_saved",
      rawRowCount: rows.length,
      mergedRowCount: holdings.length,
      pricing: [...markets.entries()].map(([market, group]) => ({
        market,
        count: group.count,
        earliest: group.times.length ? toHongKongIso(Math.min(...group.times)) : null,
        latest: group.times.length ? toHongKongIso(Math.max(...group.times)) : null,
        unknownCount: group.unknown
      }))
    },
    holdings,
    liabilities: negatives.map((entry) => ({
      kind: kindOf(entry),
      name: entry.row.name || entry.row.ticker,
      accountSource: entry.row.accountSource,
      currency: entry.currency,
      valueLocal: toText(entry.local),
      valueHKD: toText(entry.hkd)
    })),
    allocation,
    issues,
    net,
    valuationMs,
    rates,
    rows
  };
}
export {
  ALIGNMENT_TOLERANCE_MS,
  convertStrict,
  isBorrowing,
  latestSession,
  marketOf,
  normalizeFxRates,
  quoteTiming,
  valueSnapshot
};
