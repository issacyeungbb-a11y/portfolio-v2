import { normalizeCurrencyCode } from "../currency.js";
import { absolute, decimal, divide, multiply, ONE, parseDecimal, sum, toText, ZERO } from "./decimal.js";
import { resolveFlowRate } from "./flows.js";
import { canonicalCode, instrumentKey } from "./identity.js";
import { hongKongMidnight, parseInstant } from "./period.js";
import { reflectedAt, resolveTrades, tradeEventKey } from "./trades.js";
import { isBorrowing } from "./valuation.js";
const MONEY_TOLERANCE = decimal("0.01");
const QUANTITY_TOLERANCE = decimal("0.000000001");
const MAX_UNTIMED_EVENTS = 10;
const TOP_COUNT = 3;
const emptyEndpoint = () => ({ quantity: ZERO, local: ZERO, hkd: ZERO });
const emptyPart = () => ({ price: ZERO, fx: ZERO, fees: ZERO });
const addPart = (target, value) => {
  target.price += value.price;
  target.fx += value.fx;
  target.fees += value.fees;
};
const netOf = (part) => part.price + part.fx - part.fees;
const partText = (part) => ({ priceHKD: toText(part.price), fxHKD: toText(part.fx), feesHKD: toText(part.fees), netHKD: toText(netOf(part)) });
const share = (amount, portion, whole) => portion === whole ? amount : divide(multiply(amount, portion), whole);
const isInflow = (kind) => ["buy", "move_in", "external_in", "reward"].includes(kind);
const isOutflow = (kind) => ["sell", "move_out", "external_out"].includes(kind);
const eventRank = { split: 0, buy: 1, external_in: 1, reward: 1, move_out: 2, move_in: 3, sell: 4, external_out: 4, blocked: 5 };
function inOrder(events) {
  const untimedDates = new Set(events.filter((event) => event.at === null && event.kind !== "split").map((event) => event.date));
  return [...events].sort((left, right) => left.date.localeCompare(right.date) || (left.kind === "split" ? 0 : 1) - (right.kind === "split" ? 0 : 1) || (untimedDates.has(left.date) ? 0 : (left.at ?? 0) - (right.at ?? 0)) || eventRank[left.kind] - eventRank[right.kind] || left.id.localeCompare(right.id));
}
function rollQuantity(opening, events) {
  let quantity = opening;
  for (const event of inOrder(events)) {
    if (event.kind === "split") quantity = multiply(quantity, event.quantity);
    else quantity += isOutflow(event.kind) ? -event.quantity : event.quantity;
    if (quantity < -QUANTITY_TOLERANCE) return null;
  }
  return quantity;
}
function uniqueSubset(items, matches) {
  if (items.length > MAX_UNTIMED_EVENTS) return null;
  let found = null;
  for (let mask = 0; mask < 1 << items.length; mask += 1) {
    const subset = items.filter((_, index) => mask & 1 << index);
    if (!matches(subset)) continue;
    if (found) return null;
    found = subset;
  }
  return found;
}
function runLots(books, rates) {
  const parts = { original: emptyPart(), added: emptyPart(), sold: emptyPart() };
  let rewards = ZERO;
  const accountResults = /* @__PURE__ */ new Map();
  const credit = (account, amount) => accountResults.set(account, (accountResults.get(account) ?? ZERO) + amount);
  const lots = /* @__PURE__ */ new Map();
  for (const [account, { opening }] of books) {
    lots.set(account, opening.quantity > ZERO ? [{ origin: "opening", quantity: opening.quantity, basisLocal: opening.local, basisHKD: opening.hkd, feesHKD: ZERO, rate: rates.opening ?? (opening.local === ZERO ? ONE : divide(opening.hkd, opening.local)) }] : []);
  }
  const inTransit = /* @__PURE__ */ new Map();
  const take = (account, quantity) => {
    const held = lots.get(account);
    const taken = [];
    let remaining = quantity;
    while (remaining > ZERO && held.length) {
      const [first] = held;
      if (first.quantity <= remaining + QUANTITY_TOLERANCE) {
        taken.push(first);
        held.shift();
        remaining -= first.quantity;
        continue;
      }
      const portion = {
        ...first,
        quantity: remaining,
        basisLocal: share(first.basisLocal, remaining, first.quantity),
        basisHKD: share(first.basisHKD, remaining, first.quantity),
        feesHKD: share(first.feesHKD, remaining, first.quantity)
      };
      held[0] = { ...first, quantity: first.quantity - remaining, basisLocal: first.basisLocal - portion.basisLocal, basisHKD: first.basisHKD - portion.basisHKD, feesHKD: first.feesHKD - portion.feesHKD };
      taken.push(portion);
      remaining = ZERO;
    }
    return taken;
  };
  const settle = (account, batch, amount, fees, rate, target) => {
    const total = sum(batch.map((lot) => lot.quantity));
    let left = amount;
    batch.forEach((lot, index) => {
      const received = index === batch.length - 1 ? left : share(amount, lot.quantity, total);
      left -= received;
      const gain = received - lot.basisHKD;
      if (lot.origin === "reward") {
        rewards += gain;
        credit(account, gain);
        return;
      }
      const fx = multiply(lot.basisLocal, rate - lot.rate);
      const part = { price: gain - fx, fx, fees: lot.feesHKD };
      addPart(target(lot), part);
      credit(account, netOf(part));
    });
    if (fees !== ZERO) {
      parts.sold.fees += fees;
      credit(account, -fees);
    }
  };
  const all = inOrder([...books.values()].flatMap((book) => book.events.filter((event) => event.inWindow)));
  for (const event of all) {
    const held = lots.get(event.account);
    if (event.kind === "split") {
      for (const lot of held) lot.quantity = multiply(lot.quantity, event.quantity);
    } else if (event.kind === "move_out") {
      inTransit.set(event.pair, take(event.account, event.quantity));
    } else if (event.kind === "move_in") {
      held.push(...inTransit.get(event.pair) ?? []);
      inTransit.delete(event.pair);
    } else if (event.kind === "reward") {
      held.push({ origin: "reward", quantity: event.quantity, basisLocal: ZERO, basisHKD: ZERO, feesHKD: ZERO, rate: ONE });
    } else if (isInflow(event.kind)) {
      held.push({ origin: "added", quantity: event.quantity, basisLocal: event.valueLocal, basisHKD: event.valueHKD, feesHKD: event.feesHKD, rate: event.rate });
    } else {
      settle(event.account, take(event.account, event.quantity), event.valueHKD, event.feesHKD, event.rate, () => parts.sold);
    }
  }
  for (const [account, { closing }] of books) {
    const held = lots.get(account);
    if (held.length) settle(account, held, closing.hkd, ZERO, rates.closing ?? ONE, (lot) => lot.origin === "opening" ? parts.original : parts.added);
  }
  return { parts, rewards, accountResults, complete: inTransit.size === 0 };
}
function buildAttribution(params) {
  const { input, opening, closing, openingMs, closingMs, movements, total } = params;
  const issues = [];
  const { trades, issues: tradeIssues } = resolveTrades(input.trades ?? [], input.fxRatesByDate);
  issues.push(...tradeIssues);
  const timed = openingMs !== null && closingMs !== null && openingMs < closingMs;
  const instruments = /* @__PURE__ */ new Map();
  const instrumentOf = (key, seed) => {
    const current = instruments.get(key) ?? { key, ...seed, books: /* @__PURE__ */ new Map(), dividends: [] };
    if (!current.name || current.name === current.ticker) current.name = seed.name || current.name;
    instruments.set(key, current);
    return current;
  };
  const bookOf = (instrument, account) => {
    const current = instrument.books.get(account) ?? { opening: emptyEndpoint(), closing: emptyEndpoint(), events: [] };
    instrument.books.set(account, current);
    return current;
  };
  const balances = /* @__PURE__ */ new Map();
  const balanceOf = (account, currency, borrowing) => {
    const key = [account, currency, borrowing].join("|");
    const current = balances.get(key) ?? { account, currency, borrowing, opening: emptyEndpoint(), closing: emptyEndpoint(), expected: ZERO, expectedHKD: ZERO, lastRate: null };
    balances.set(key, current);
    return current;
  };
  const add = (target, quantity, local, hkd) => {
    target.quantity += quantity;
    target.local += local;
    target.hkd = target.hkd === null || hkd === null ? null : target.hkd + hkd;
  };
  for (const [side, valuation] of [["opening", opening], ["closing", closing]]) {
    for (const { row, currency, quantity, local, hkd } of valuation?.rows ?? []) {
      if (isBorrowing(row) || row.assetType === "cash") add(balanceOf(row.accountSource, currency, isBorrowing(row))[side], quantity, local, hkd);
      else add(bookOf(instrumentOf(instrumentKey({ ...row, currency }), { ticker: row.ticker || row.name, name: row.name, assetType: row.assetType, currency }), row.accountSource)[side], quantity, local, hkd);
    }
  }
  const rateOf = (currency, side) => side?.rates[currency] ?? null;
  const windowOf = (event, assetType, currency) => {
    if (!timed) return null;
    const [inOpening, inClosing] = [openingMs, closingMs].map((at) => reflectedAt(event, at, assetType, currency));
    return inOpening === true || inClosing === false ? false : inOpening === null || inClosing === null ? null : true;
  };
  const push = (instrument, event) => bookOf(instrument, event.account).events.push(event);
  const seedOf = (entry, currency) => ({ ticker: entry.ticker, name: entry.name || entry.ticker, assetType: entry.assetType, currency });
  const lateKeys = /* @__PURE__ */ new Set();
  for (const trade of trades) {
    const id = tradeEventKey(trade.input);
    const date = trade.date ?? "";
    const inWindow = trade.date ? windowOf({ at: trade.at, date: trade.date }, trade.input.assetType, trade.positionCurrency) : null;
    if (recordedLate(trade, openingMs, closingMs)) lateKeys.add(trade.key);
    if (inWindow === false) continue;
    push(instrumentOf(trade.key, seedOf(trade.input, trade.positionCurrency)), {
      id,
      kind: trade.problem ? "blocked" : trade.sign === 1 ? "buy" : "sell",
      date,
      at: trade.at,
      account: trade.account,
      quantity: trade.quantity,
      valueLocal: trade.problem ? null : trade.currency === trade.positionCurrency ? trade.gross : divide(trade.grossHKD, trade.positionRate),
      valueHKD: trade.grossHKD,
      feesHKD: trade.feesHKD,
      rate: trade.positionRate,
      pair: null,
      inWindow,
      trade,
      problem: trade.problem
    });
    if (trade.problem || !trade.cash?.ticker) continue;
    const settlement = { ticker: trade.cash.ticker, assetType: trade.input.assetType, currency: trade.cash.currency };
    push(instrumentOf(instrumentKey(settlement), seedOf(settlement, settlement.currency)), {
      id,
      kind: trade.sign === 1 ? "sell" : "buy",
      date,
      at: trade.at,
      account: trade.cash.account,
      quantity: absolute(trade.cash.local),
      valueLocal: absolute(trade.cash.local),
      valueHKD: absolute(trade.cash.amountHKD),
      feesHKD: ZERO,
      rate: trade.cash.local === ZERO ? ONE : divide(trade.cash.amountHKD, trade.cash.local),
      pair: null,
      inWindow,
      problem: null
    });
  }
  const flowsByEvent = new Map(movements.filter((entry) => entry.classification === "external").map((entry) => [entry.record.eventId, entry]));
  const inKind = /* @__PURE__ */ new Set();
  const pairs = /* @__PURE__ */ new Map();
  for (const move of input.positionMoves ?? []) {
    if (move.kind === "internal_transfer" && move.eventId) pairs.set(move.eventId, [...pairs.get(move.eventId) ?? [], move]);
  }
  for (const move of input.positionMoves ?? []) {
    const currency = normalizeCurrencyCode(move.currency || "");
    const quantity = parseDecimal(move.quantity);
    const at = parseInstant(move.effectiveAt);
    const date = move.date && hongKongMidnight(move.date) !== null ? move.date : null;
    const flow = move.kind === "external_transfer" && move.eventId ? flowsByEvent.get(move.eventId) : void 0;
    const inWindow = flow ? flow.inWindow : date === null ? null : windowOf({ at, date }, move.assetType, currency);
    if (inWindow === false) continue;
    const rate = date === null ? null : resolveFlowRate({ currency, fxRateToHKD: null }, date, input.fxRatesByDate).rate;
    const pair = move.eventId ? pairs.get(move.eventId) ?? [] : [];
    const paired = pair.length === 2 && sum(pair.map((entry) => parseDecimal(entry.quantity) ?? ONE)) === ZERO && instrumentKey(pair[0]) === instrumentKey(pair[1]) && pair[0].date === pair[1].date;
    const problem = date === null || quantity === null || quantity === ZERO ? "move_invalid" : move.kind === "manual_adjustment" ? "manual_adjustment" : move.kind === "position_created" ? "position_added_without_trade" : move.kind === "internal_transfer" ? paired ? null : "internal_transfer_unpaired" : move.kind === "reward" ? quantity > ZERO ? null : "move_invalid" : !flow || flow.amountHKD > ZERO !== quantity > ZERO ? "transfer_value_missing" : rate === null ? "trade_fx_missing" : null;
    if (flow && !problem) inKind.add(flow.record.eventId);
    const kind = problem ? "blocked" : move.kind === "reward" ? "reward" : move.kind === "internal_transfer" ? quantity > ZERO ? "move_in" : "move_out" : quantity > ZERO ? "external_in" : "external_out";
    push(instrumentOf(instrumentKey({ ...move, currency }), seedOf(move, currency)), {
      id: `move|${move.source}|${move.id}`,
      kind,
      date: date ?? "",
      at,
      account: move.accountSource,
      quantity: absolute(quantity ?? ZERO),
      valueLocal: flow && rate ? divide(absolute(flow.amountHKD), rate) : null,
      valueHKD: flow ? absolute(flow.amountHKD) : null,
      feesHKD: ZERO,
      rate,
      pair: move.eventId ?? null,
      inWindow,
      problem
    });
  }
  for (const action of input.corporateActions ?? []) {
    const ratio = parseDecimal(action.ratio);
    const instrument = instruments.get(instrumentKey(action));
    if (action.kind !== "split" || !instrument) continue;
    const inWindow = windowOf({ at: null, date: action.exDate }, action.assetType, action.currency);
    if (inWindow === false) continue;
    for (const account of instrument.books.keys()) {
      push(instrument, {
        id: `split|${action.id}|${account}`,
        kind: ratio !== null && ratio > ZERO ? "split" : "blocked",
        date: action.exDate,
        at: null,
        account,
        quantity: ratio ?? ONE,
        valueLocal: null,
        valueHKD: null,
        feesHKD: ZERO,
        rate: null,
        pair: null,
        inWindow,
        problem: ratio !== null && ratio > ZERO ? null : "split_ratio_missing"
      });
    }
  }
  const reasonsByKey = /* @__PURE__ */ new Map();
  const flag = (key, reason) => reasonsByKey.set(key, (reasonsByKey.get(key) ?? /* @__PURE__ */ new Set()).add(reason));
  const decisions = /* @__PURE__ */ new Map();
  const conflicted = /* @__PURE__ */ new Set();
  for (const instrument of instruments.values()) {
    for (const book of instrument.books.values()) {
      if (!timed) {
        flag(instrument.key, "valuation_time_unknown");
        continue;
      }
      if (book.opening.hkd === null || book.closing.hkd === null) {
        flag(instrument.key, "endpoint_value_missing");
        continue;
      }
      const blocked = book.events.filter((event) => event.kind === "blocked" || event.problem);
      if (blocked.length) {
        blocked.forEach((event) => flag(instrument.key, event.problem));
        continue;
      }
      if (book.opening.quantity < ZERO || book.closing.quantity < ZERO) {
        flag(instrument.key, "short_position");
        continue;
      }
      const fixed = book.events.filter((event) => event.inWindow === true);
      const untimed = book.events.filter((event) => event.inWindow === null);
      const ties = (subset) => {
        const rolled = rollQuantity(book.opening.quantity, [...fixed, ...subset]);
        return rolled !== null && absolute(rolled - book.closing.quantity) <= QUANTITY_TOLERANCE;
      };
      const chosen = uniqueSubset(untimed, ties);
      if (!chosen) {
        flag(instrument.key, untimed.length ? "trade_timing_unknown" : rollQuantity(book.opening.quantity, fixed) === null ? "sold_more_than_held" : "quantity_mismatch");
        if (lateKeys.has(instrument.key)) flag(instrument.key, "trade_recorded_late");
        continue;
      }
      for (const event of untimed) {
        const included = chosen.includes(event);
        if (decisions.has(event.id) && decisions.get(event.id) !== included) conflicted.add(event.id);
        decisions.set(event.id, included);
      }
    }
  }
  for (const instrument of instruments.values()) {
    for (const event of [...instrument.books.values()].flatMap((book) => book.events)) {
      if (event.inWindow === null && conflicted.has(event.id)) flag(instrument.key, "trade_timing_unknown");
      else if (event.inWindow === null && decisions.has(event.id)) event.inWindow = decisions.get(event.id);
    }
    const moves = [...instrument.books.values()].flatMap((book) => book.events).filter((event) => event.inWindow && (event.kind === "move_in" || event.kind === "move_out"));
    for (const pair of new Set(moves.map((event) => event.pair))) {
      if (moves.filter((event) => event.pair === pair).length !== 2) flag(instrument.key, "internal_transfer_unpaired");
    }
  }
  const usableTrade = (trade, event) => !trade.problem && event?.kind !== "blocked" && event?.inWindow === true;
  const eventByTrade = new Map([...instruments.values()].flatMap((instrument) => [...instrument.books.values()].flatMap((book) => book.events.filter((event) => event.trade).map((event) => [event.trade, event]))));
  const windowTrades = trades.filter((trade) => usableTrade(trade, eventByTrade.get(trade)));
  const lineTotals = { dividend: ZERO, interest: ZERO, income: ZERO, movementFees: ZERO, transferCost: params.transitDelta };
  const causes = [];
  const cause = (code, amount, extra = {}) => {
    if (amount !== ZERO) causes.push({ code, amountHKD: toText(amount), ...extra });
  };
  const entryNotes = [];
  const post = (account, currency, borrowing, local, amountHKD, rate) => {
    const balance = balanceOf(account, currency, borrowing);
    balance.expected += local;
    balance.expectedHKD += amountHKD;
    balance.lastRate = rate;
  };
  for (const trade of windowTrades) {
    const cash = trade.cash;
    if (!cash.ticker) post(cash.account, cash.currency, false, cash.local, cash.amountHKD, cash.local === ZERO ? trade.rate : divide(cash.amountHKD, cash.local));
  }
  const matchDividend = (movement) => {
    const ticker = movement.record.incomeTicker?.trim();
    if (!ticker) return null;
    const found = [...instruments.values()].filter((entry) => entry.assetType !== "cash" && canonicalCode(entry.ticker, entry.assetType, entry.currency) === canonicalCode(ticker, entry.assetType, entry.currency));
    if (!found.length) return instrumentOf(instrumentKey({ ticker, assetType: "stock", currency: movement.currency }), { ticker, name: ticker, assetType: "stock", currency: movement.currency });
    return found.length === 1 ? found[0] : null;
  };
  const apply = (movement) => {
    const { record, classification, local, amountHKD, currency, rate } = movement;
    if (inKind.has(record.eventId)) return;
    post(record.accountSource, currency, false, local, amountHKD, rate);
    if (classification === "borrowing") post(record.accountSource, currency, true, -local, -amountHKD, rate);
    else if (classification === "internal_transfer") lineTotals.transferCost += amountHKD;
    else if (classification === "valuation_adjustment") cause("valuation_adjustment", amountHKD, { accountSource: record.accountSource, recordIds: [record.id] });
    else if (classification === "fee" || classification === "income") {
      if (record.incomeKind === "interest") lineTotals.interest += amountHKD;
      else if (classification === "fee") lineTotals.movementFees += amountHKD;
      else if (record.incomeKind === "dividend") {
        lineTotals.dividend += amountHKD;
        const instrument = matchDividend(movement);
        if (instrument) {
          bookOf(instrument, record.accountSource);
          instrument.dividends.push({ account: record.accountSource, amountHKD });
        }
      } else lineTotals.income += amountHKD;
    }
  };
  for (const movement of movements) if (movement.inWindow) apply(movement);
  const closingRateOf = (entry) => rateOf(entry.currency, closing) ?? (entry.closing.local !== ZERO && entry.closing.hkd !== null ? divide(entry.closing.hkd, entry.closing.local) : null) ?? entry.lastRate ?? rateOf(entry.currency, opening);
  const untimedMovements = timed ? movements.filter((entry) => entry.inWindow === null && !["external", "internal_transfer"].includes(entry.classification) && !inKind.has(entry.record.eventId)) : [];
  for (const key of new Set(untimedMovements.map((entry) => `${entry.record.accountSource}|${entry.currency}`))) {
    const group = untimedMovements.filter((entry) => `${entry.record.accountSource}|${entry.currency}` === key);
    const balance = balanceOf(group[0].record.accountSource, group[0].currency, false);
    const gap = balance.closing.local - balance.opening.local - balance.expected;
    const chosen = uniqueSubset(group, (subset) => absolute(gap - sum(subset.map((entry) => entry.local))) < MONEY_TOLERANCE);
    if (chosen) chosen.forEach(apply);
    else {
      entryNotes.push("movement_timing_unknown");
      issues.push({
        code: "movement_timing_unknown",
        area: "attribution",
        severity: "review",
        accountSource: group[0].record.accountSource,
        recordIds: group.map((entry) => entry.record.id),
        message: "\u6536\u76CA\u3001\u8CBB\u7528\u6216\u501F\u9084\u6B3E\u8207\u5FEB\u7167\u540C\u65E5\uFF0C\u4F46\u6C92\u6709\u751F\u6548\u6642\u9593\uFF0C\u672A\u80FD\u5224\u65B7\u662F\u5426\u5C6C\u65BC\u672C\u671F\uFF1B\u6709\u95DC\u5DEE\u984D\u5217\u5165\u672A\u5206\u914D\u3002"
      });
    }
  }
  const fx = { assets: ZERO, cash: ZERO, borrowing: ZERO };
  const gaps = /* @__PURE__ */ new Map();
  for (const balance of balances.values()) {
    if (balance.opening.hkd === null || balance.closing.hkd === null) continue;
    const rate = closingRateOf(balance);
    const change = balance.closing.hkd - balance.opening.hkd - balance.expectedHKD;
    const gap = rate === null ? change : multiply(balance.closing.local - balance.opening.local - balance.expected, rate);
    fx[balance.borrowing ? "borrowing" : "cash"] += change - gap;
    gaps.set(balance.account, (gaps.get(balance.account) ?? ZERO) + gap);
  }
  for (const [accountSource, gap] of gaps) cause("balance_unreconciled", gap, { accountSource });
  for (const sameCurrency of [true, false]) {
    const group = windowTrades.filter((trade) => trade.cash.currency === trade.currency === sameCurrency);
    const difference = sum(group.map((trade) => trade.cash.amountHKD + BigInt(trade.sign) * trade.grossHKD + trade.feesHKD));
    cause(sameCurrency ? "settlement_amount_difference" : "settlement_rate_difference", difference, { recordIds: group.map((trade) => trade.id) });
  }
  const totals = { original: emptyPart(), added: emptyPart(), reduced: emptyPart(), closed: emptyPart() };
  let rewards = ZERO;
  const assets = [];
  const verified = total !== null;
  for (const instrument of instruments.values()) {
    const books = [...instrument.books.entries()];
    const events = books.flatMap(([, book]) => book.events);
    const endpoint = (side) => {
      const quantity = sum(books.map(([, book]) => book[side].quantity));
      const missing = books.some(([, book]) => book[side].hkd === null);
      return { quantity, local: sum(books.map(([, book]) => book[side].local)), hkd: missing ? null : sum(books.map(([, book]) => book[side].hkd)) };
    };
    const [start, end] = [endpoint("opening"), endpoint("closing")];
    const active = events.filter((event) => event.inWindow);
    if (start.quantity === ZERO && end.quantity === ZERO && !events.length && !instrument.dividends.length) continue;
    const of = (kinds, field) => sum(active.filter((event) => kinds.includes(event.kind)).map((event) => event[field] ?? ZERO));
    const change = start.hkd === null || end.hkd === null ? null : end.hkd - start.hkd;
    const distributions = sum(instrument.dividends.map((entry) => entry.amountHKD));
    const reasons = [...reasonsByKey.get(instrument.key) ?? []];
    const impliedRate = (side, value) => rateOf(instrument.currency, side) ?? (value.local !== ZERO && value.hkd !== null ? divide(value.hkd, value.local) : null);
    const lots = reasons.length ? null : runLots(instrument.books, { opening: impliedRate(opening, start), closing: impliedRate(closing, end) });
    if (lots && !lots.complete) reasons.push("internal_transfer_unpaired");
    const [purchases, sales, fees] = [of(["buy"], "valueHKD"), of(["sell"], "valueHKD"), of(["buy", "sell"], "feesHKD")];
    const netTransfer = of(["external_in"], "valueHKD") - of(["external_out"], "valueHKD");
    const flowsOnly = change === null ? null : change - purchases + sales - fees - netTransfer;
    const resolved = lots !== null && reasons.length === 0 && flowsOnly !== null;
    const result = resolved ? flowsOnly + distributions : null;
    const closed = end.quantity === ZERO;
    if (resolved && verified) {
      addPart(totals.original, lots.parts.original);
      addPart(totals.added, lots.parts.added);
      addPart(closed ? totals.closed : totals.reduced, lots.parts.sold);
      rewards += lots.rewards;
    } else if (verified) cause("asset_unresolved", flowsOnly ?? ZERO, { ticker: instrument.ticker });
    const hadSplit = active.some((event) => event.kind === "split");
    const traded = active.some((event) => event.kind === "buy" || event.kind === "sell");
    const adjustedStart = rollQuantity(start.quantity, active.filter((event) => event.kind === "split" && event.account === books[0][0])) ?? start.quantity;
    const status2 = start.quantity === ZERO && end.quantity === ZERO ? events.length ? "round_trip" : "distribution_only" : start.quantity === ZERO ? "new" : closed ? "closed" : end.quantity > adjustedStart ? "added" : end.quantity < adjustedStart ? "reduced" : "held";
    if (!resolved && change !== null && looksLikeSplit(start, end)) reasons.push("possible_split");
    const common = start.quantity < end.quantity ? start.quantity : end.quantity;
    const estimated = resolved || hadSplit || common <= ZERO || start.hkd === null || end.hkd === null || reasons.includes("possible_split") ? null : share(end.hkd, common, end.quantity) - share(start.hkd, common, start.quantity);
    const showDetail = resolved && verified;
    const text = (value) => showDetail ? toText(value) : null;
    assets.push({
      result,
      row: {
        key: instrument.key,
        ticker: instrument.ticker,
        name: instrument.name,
        assetType: instrument.assetType,
        currency: instrument.currency,
        status: status2,
        level: !resolved ? "value_only" : verified ? "full" : "provisional",
        openingQuantity: toText(start.quantity),
        closingQuantity: toText(end.quantity),
        openingValueHKD: start.hkd === null ? null : toText(start.hkd),
        closingValueHKD: end.hkd === null ? null : toText(end.hkd),
        valueChangeHKD: change === null ? null : toText(change),
        purchasesHKD: text(purchases),
        salesHKD: text(sales),
        distributionsHKD: text(distributions),
        feesHKD: text(fees),
        netTransferHKD: text(netTransfer),
        resultHKD: text(result ?? ZERO),
        provisionalHKD: resolved && !verified ? toText(result) : null,
        parts: showDetail ? {
          original: partText(lots.parts.original),
          added: partText(lots.parts.added),
          reduced: partText(closed ? emptyPart() : lots.parts.sold),
          closed: partText(closed ? lots.parts.sold : emptyPart()),
          rewardsHKD: toText(lots.rewards)
        } : null,
        estimatedPriceEffectHKD: estimated === null ? null : toText(estimated),
        accounts: books.map(([accountSource, book]) => ({
          accountSource,
          openingQuantity: toText(book.opening.quantity),
          closingQuantity: toText(book.closing.quantity),
          resultHKD: showDetail ? toText((lots.accountResults.get(accountSource) ?? ZERO) + sum(instrument.dividends.filter((entry) => entry.account === accountSource).map((entry) => entry.amountHKD))) : null
        })),
        tradeIds: [...new Set(events.filter((event) => event.trade && event.inWindow !== false).map((event) => event.trade.id))],
        reasons,
        notes: [
          ...events.some((event) => decisions.has(event.id)) && resolved ? ["timing_resolved_by_quantity"] : [],
          ...traded && active.some((event) => event.kind === "move_in") ? ["transfer_carries_basis"] : []
        ]
      }
    });
  }
  const batches = [totals.original, totals.added, totals.reduced, totals.closed];
  fx.assets += sum(batches.map((part) => part.fx));
  const tradeFees = -sum(batches.map((part) => part.fees));
  const fxTotal = fx.assets + fx.cash + fx.borrowing;
  const feeTotal = tradeFees + lineTotals.movementFees + lineTotals.transferCost;
  const unresolved = assets.filter((entry) => entry.row.level === "value_only");
  const amounts = [
    ...["original", "added", "reduced", "closed"].map((key) => [key, totals[key].price, { netHKD: toText(netOf(totals[key])) }]),
    ["fx", fxTotal, { parts: [["assets", fx.assets], ["cash", fx.cash], ["borrowing", fx.borrowing]].map(([key, amount]) => ({ key, amountHKD: toText(amount) })) }],
    ["dividend", lineTotals.dividend, {}],
    ["interest", lineTotals.interest, {}],
    ["fees", feeTotal, { parts: [["trades", tradeFees], ["records", lineTotals.movementFees], ["transfers", lineTotals.transferCost]].map(([key, amount]) => ({ key, amountHKD: toText(amount) })) }],
    ["income_unclassified", lineTotals.income, {}],
    ["rewards", rewards, {}]
  ];
  const explained = sum(amounts.map(([, amount]) => amount));
  if (verified) {
    const known = sum(causes.map((entry) => decimal(entry.amountHKD)));
    cause("unidentified", total - explained - known);
  }
  const unallocated = verified ? total - explained : null;
  const status = !verified ? "not_reconciled" : unresolved.length === 0 && absolute(unallocated) < MONEY_TOLERANCE && causes.every((entry) => absolute(decimal(entry.amountHKD)) < MONEY_TOLERANCE) ? "reconciled" : "partial";
  const lineReasons = verified ? unresolved.length ? ["some_assets_unresolved"] : [] : params.totalReasons;
  const magnitude = (value) => value === null ? -ONE : absolute(value);
  assets.sort((left, right) => magnitude(right.result) > magnitude(left.result) ? 1 : magnitude(right.result) < magnitude(left.result) ? -1 : left.row.key.localeCompare(right.row.key));
  const ranked = assets.filter((entry) => entry.row.level === "full");
  for (const { row } of unresolved) {
    issues.push({ code: "asset_attribution_incomplete", area: "attribution", severity: "review", message: `${row.name}\uFF1A\u6210\u4EA4\u6216\u6578\u91CF\u8CC7\u6599\u672A\u80FD\u6838\u5C0D\uFF0C\u53EA\u5217\u5E02\u503C\u8B8A\u5316\uFF0C\u4E0D\u8A08\u7B97\u8CA2\u737B\u3002`, recordIds: row.tradeIds });
  }
  if (verified && status === "partial") issues.push({ code: "attribution_unallocated", area: "attribution", severity: "review", message: "\u640D\u76CA\u6B78\u56E0\u6709\u672A\u5206\u914D\u9805\u76EE\uFF0C\u5DF2\u8207\u7D44\u5408\u7E3D\u640D\u76CA\u6838\u5C0D\u4E26\u53E6\u884C\u5217\u51FA\u3002", amountHKD: toText(unallocated) });
  return {
    attribution: {
      status,
      lotMethod: "fifo_opening_first",
      totalHKD: verified ? toText(total) : null,
      explainedHKD: verified ? toText(explained) : null,
      unallocatedHKD: unallocated === null ? null : toText(unallocated),
      lines: amounts.map(([key, amount, extra]) => ({ key, amountHKD: verified ? toText(amount) : null, ...verified ? extra : {}, reasons: lineReasons })),
      unallocatedCauses: verified ? causes.sort((left, right) => absolute(decimal(right.amountHKD)) > absolute(decimal(left.amountHKD)) ? 1 : -1) : [],
      assets: assets.map((entry) => entry.row),
      topContributors: ranked.filter((entry) => entry.result > ZERO).slice(0, TOP_COUNT).map((entry) => entry.row.key),
      topDetractors: ranked.filter((entry) => entry.result < ZERO).slice(0, TOP_COUNT).map((entry) => entry.row.key),
      unresolvedCount: unresolved.length,
      tradeCount: windowTrades.length,
      reasons: [.../* @__PURE__ */ new Set([...verified ? [] : params.totalReasons, ...entryNotes])]
    },
    issues,
    trades,
    windowTrades,
    inKindEvents: inKind,
    instruments: assets.map(({ row }) => {
      const instrument = instruments.get(row.key);
      return {
        key: row.key,
        ticker: row.ticker,
        name: row.name,
        assetType: row.assetType,
        currency: row.currency,
        openingQuantity: decimal(row.openingQuantity),
        closingQuantity: decimal(row.closingQuantity),
        closingLocal: sum([...instrument.books.values()].map((book) => book.closing.local)),
        closingRate: rateOf(row.currency, closing),
        resolved: row.level !== "value_only"
      };
    })
  };
}
function recordedLate(trade, openingMs, closingMs) {
  const recorded = parseInstant(trade.input.recordedAt);
  if (recorded === null || trade.date === null || openingMs === null || closingMs === null) return false;
  const reflected = (valuationMs) => reflectedAt({ at: trade.at, date: trade.date }, valuationMs, trade.input.assetType, trade.positionCurrency) === true;
  return reflected(openingMs) ? recorded > openingMs && recorded <= closingMs : reflected(closingMs) && recorded > closingMs;
}
function looksLikeSplit(start, end) {
  if (start.quantity <= ZERO || end.quantity <= ZERO || !start.hkd || !end.hkd) return false;
  const quantityRatio = divide(end.quantity, start.quantity);
  const valueRatio = divide(end.hkd, start.hkd);
  return (quantityRatio >= decimal("1.9") || quantityRatio <= decimal("0.53")) && valueRatio > decimal("0.6") && valueRatio < decimal("1.67");
}
export {
  buildAttribution,
  uniqueSubset
};
