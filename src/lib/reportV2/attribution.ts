import type { MonthlyFactsInput, ReportV2Issue } from '../../types/reportV2';
import type {
  AssetTradeStatus, AttributionPart, PositionMoveInput, ReportV2AssetAttribution, ReportV2Attribution, ReportV2AttributionLine, UnallocatedCause,
} from '../../types/reportV2Phase2';
import { normalizeCurrencyCode } from '../currency.js';
import { absolute, decimal, divide, multiply, ONE, parseDecimal, sum, toText, ZERO, type Decimal } from './decimal.js';
import { resolveFlowRate, type FlowMovement } from './flows.js';
import { canonicalCode, instrumentKey } from './identity.js';
import { hongKongMidnight, parseInstant } from './period.js';
import { reflectedAt, resolveTrades, tradeEventKey, type ResolvedTrade } from './trades.js';
import { isBorrowing, type ValuationResult } from './valuation.js';

const MONEY_TOLERANCE = decimal('0.01');
/** 數量相差少於十億分之一視為浮點誤差。 */
const QUANTITY_TOLERANCE = decimal('0.000000001');
/** 只有日期的事件最多十項才逐一比對數量，避免組合過多。 */
const MAX_UNTIMED_EVENTS = 10;
const TOP_COUNT = 3;

type EventKind = 'buy' | 'sell' | 'split' | 'move_in' | 'move_out' | 'external_in' | 'external_out' | 'reward' | 'blocked';

/** 影響某帳戶某項資產數量的一宗事件。 */
interface PositionEvent {
  id: string;
  kind: EventKind;
  date: string;
  at: number | null;
  account: string;
  /** 正數；拆股時為比率。 */
  quantity: Decimal;
  /** 未扣費的原幣及港元價值；沒有即為 null。 */
  valueLocal: Decimal | null;
  valueHKD: Decimal | null;
  feesHKD: Decimal;
  /** 持倉幣別當日兌港元匯率。 */
  rate: Decimal | null;
  /** 同一宗內部轉移的兩邊相同。 */
  pair: string | null;
  inWindow: boolean | null;
  trade?: ResolvedTrade;
  problem: string | null;
}

interface Endpoint { quantity: Decimal; local: Decimal; hkd: Decimal | null }
interface Book { opening: Endpoint; closing: Endpoint; events: PositionEvent[] }
interface Instrument {
  key: string; ticker: string; name: string; assetType: string; currency: string;
  books: Map<string, Book>;
  dividends: Array<{ account: string; amountHKD: Decimal }>;
}
type Origin = 'opening' | 'added' | 'reward';
interface Lot { origin: Origin; quantity: Decimal; basisLocal: Decimal; basisHKD: Decimal; feesHKD: Decimal; rate: Decimal }
interface Part { price: Decimal; fx: Decimal; fees: Decimal }

/** 供比較基準及交易檢討共用的中間結果。 */
export interface AttributionResult {
  attribution: ReportV2Attribution;
  issues: ReportV2Issue[];
  trades: ResolvedTrade[];
  /** 已確定落在兩次估值之間的成交。 */
  windowTrades: ResolvedTrade[];
  /** 屬實物轉移、不經現金的外部資金事件。 */
  inKindEvents: Set<string>;
  instruments: Array<{ key: string; ticker: string; name: string; assetType: string; currency: string; openingQuantity: Decimal; closingQuantity: Decimal; closingLocal: Decimal; closingRate: Decimal | null; resolved: boolean }>;
}

const emptyEndpoint = (): Endpoint => ({ quantity: ZERO, local: ZERO, hkd: ZERO });
const emptyPart = (): Part => ({ price: ZERO, fx: ZERO, fees: ZERO });
const addPart = (target: Part, value: Part) => { target.price += value.price; target.fx += value.fx; target.fees += value.fees; };
const netOf = (part: Part) => part.price + part.fx - part.fees;
const partText = (part: Part): AttributionPart => ({ priceHKD: toText(part.price), fxHKD: toText(part.fx), feesHKD: toText(part.fees), netHKD: toText(netOf(part)) });
const share = (amount: Decimal, portion: Decimal, whole: Decimal) => (portion === whole ? amount : divide(multiply(amount, portion), whole));

const isInflow = (kind: EventKind) => ['buy', 'move_in', 'external_in', 'reward'].includes(kind);
const isOutflow = (kind: EventKind) => ['sell', 'move_out', 'external_out'].includes(kind);

/** 同日事件的次序：拆股在開市前生效；時間相同或沒有時間者，先買入，次移倉（先出後入），最後賣出。 */
const eventRank: Record<EventKind, number> = { split: 0, buy: 1, external_in: 1, reward: 1, move_out: 2, move_in: 3, sell: 4, external_out: 4, blocked: 5 };
function inOrder(events: PositionEvent[]): PositionEvent[] {
  const untimedDates = new Set(events.filter((event) => event.at === null && event.kind !== 'split').map((event) => event.date));
  return [...events].sort((left, right) => left.date.localeCompare(right.date)
    || (left.kind === 'split' ? 0 : 1) - (right.kind === 'split' ? 0 : 1)
    || (untimedDates.has(left.date) ? 0 : (left.at ?? 0) - (right.at ?? 0))
    || eventRank[left.kind] - eventRank[right.kind] || left.id.localeCompare(right.id));
}

/** 由期初數量逐宗推算期末數量；途中變為負數即代表紀錄不全。 */
function rollQuantity(opening: Decimal, events: PositionEvent[]): Decimal | null {
  let quantity = opening;
  for (const event of inOrder(events)) {
    if (event.kind === 'split') quantity = multiply(quantity, event.quantity);
    else quantity += isOutflow(event.kind) ? -event.quantity : event.quantity;
    if (quantity < -QUANTITY_TOLERANCE) return null;
  }
  return quantity;
}

/** 在所有可能組合中，只有唯一一個與目標吻合時才採用；沒有或多於一個均視為未能確定。 */
export function uniqueSubset<T>(items: T[], matches: (subset: T[]) => boolean): T[] | null {
  if (items.length > MAX_UNTIMED_EVENTS) return null;
  let found: T[] | null = null;
  for (let mask = 0; mask < 1 << items.length; mask += 1) {
    const subset = items.filter((_, index) => mask & (1 << index));
    if (!matches(subset)) continue;
    if (found) return null;
    found = subset;
  }
  return found;
}

/**
 * 以期初價重設的月內成效。每批持倉的損益拆為：
 * 匯率影響＝起始原幣價值 × 匯率變動；價格影響＝其餘部分。兩者相加必等於該批的港元損益。
 */
function runLots(books: Map<string, Book>, rates: { opening: Decimal | null; closing: Decimal | null }) {
  const parts = { original: emptyPart(), added: emptyPart(), sold: emptyPart() };
  let rewards = ZERO;
  const accountResults = new Map<string, Decimal>();
  const credit = (account: string, amount: Decimal) => accountResults.set(account, (accountResults.get(account) ?? ZERO) + amount);
  const lots = new Map<string, Lot[]>();
  for (const [account, { opening }] of books) {
    lots.set(account, opening.quantity > ZERO
      ? [{ origin: 'opening', quantity: opening.quantity, basisLocal: opening.local, basisHKD: opening.hkd!, feesHKD: ZERO, rate: rates.opening ?? (opening.local === ZERO ? ONE : divide(opening.hkd!, opening.local)) }]
      : []);
  }
  const inTransit = new Map<string, Lot[]>();
  /** 先扣期初持倉，再按買入先後扣減。 */
  const take = (account: string, quantity: Decimal): Lot[] => {
    const held = lots.get(account)!;
    const taken: Lot[] = [];
    let remaining = quantity;
    while (remaining > ZERO && held.length) {
      const [first] = held;
      if (first.quantity <= remaining + QUANTITY_TOLERANCE) { taken.push(first); held.shift(); remaining -= first.quantity; continue; }
      const portion: Lot = { ...first, quantity: remaining, basisLocal: share(first.basisLocal, remaining, first.quantity),
        basisHKD: share(first.basisHKD, remaining, first.quantity), feesHKD: share(first.feesHKD, remaining, first.quantity) };
      held[0] = { ...first, quantity: first.quantity - remaining, basisLocal: first.basisLocal - portion.basisLocal, basisHKD: first.basisHKD - portion.basisHKD, feesHKD: first.feesHKD - portion.feesHKD };
      taken.push(portion);
      remaining = ZERO;
    }
    return taken;
  };
  /** 把一筆所得按數量分配到各批；最後一批取餘數，確保合計不差分毫。 */
  const settle = (account: string, batch: Lot[], amount: Decimal, fees: Decimal, rate: Decimal, target: (lot: Lot) => Part) => {
    const total = sum(batch.map((lot) => lot.quantity));
    let left = amount;
    batch.forEach((lot, index) => {
      const received = index === batch.length - 1 ? left : share(amount, lot.quantity, total);
      left -= received;
      const gain = received - lot.basisHKD;
      if (lot.origin === 'reward') { rewards += gain; credit(account, gain); return; }
      const fx = multiply(lot.basisLocal, rate - lot.rate);
      const part: Part = { price: gain - fx, fx, fees: lot.feesHKD };
      addPart(target(lot), part);
      credit(account, netOf(part));
    });
    if (fees !== ZERO) { parts.sold.fees += fees; credit(account, -fees); }
  };

  const all = inOrder([...books.values()].flatMap((book) => book.events.filter((event) => event.inWindow)));
  for (const event of all) {
    const held = lots.get(event.account)!;
    if (event.kind === 'split') {
      for (const lot of held) lot.quantity = multiply(lot.quantity, event.quantity);
    } else if (event.kind === 'move_out') {
      inTransit.set(event.pair!, take(event.account, event.quantity));
    } else if (event.kind === 'move_in') {
      held.push(...(inTransit.get(event.pair!) ?? []));
      inTransit.delete(event.pair!);
    } else if (event.kind === 'reward') {
      held.push({ origin: 'reward', quantity: event.quantity, basisLocal: ZERO, basisHKD: ZERO, feesHKD: ZERO, rate: ONE });
    } else if (isInflow(event.kind)) {
      held.push({ origin: 'added', quantity: event.quantity, basisLocal: event.valueLocal!, basisHKD: event.valueHKD!, feesHKD: event.feesHKD, rate: event.rate! });
    } else {
      settle(event.account, take(event.account, event.quantity), event.valueHKD!, event.feesHKD, event.rate!, () => parts.sold);
    }
  }
  for (const [account, { closing }] of books) {
    const held = lots.get(account)!;
    if (held.length) settle(account, held, closing.hkd!, ZERO, rates.closing ?? ONE, (lot) => (lot.origin === 'opening' ? parts.original : parts.added));
  }
  return { parts, rewards, accountResults, complete: inTransit.size === 0 };
}

export function buildAttribution(params: {
  input: MonthlyFactsInput;
  opening: ValuationResult | null;
  closing: ValuationResult | null;
  openingMs: number | null;
  closingMs: number | null;
  movements: FlowMovement[];
  /** 期末減期初的在途轉帳調整。 */
  transitDelta: Decimal;
  /** 已核實的組合損益；未能核實時為 null，單項結果只作情境參考。 */
  total: Decimal | null;
  totalReasons: string[];
}): AttributionResult {
  const { input, opening, closing, openingMs, closingMs, movements, total } = params;
  const issues: ReportV2Issue[] = [];
  const { trades, issues: tradeIssues } = resolveTrades(input.trades ?? [], input.fxRatesByDate);
  issues.push(...tradeIssues);
  const timed = openingMs !== null && closingMs !== null && openingMs < closingMs;

  /* 一、按帳戶建立每項資產的兩端數量及市值。 */
  const instruments = new Map<string, Instrument>();
  const instrumentOf = (key: string, seed: Omit<Instrument, 'key' | 'books' | 'dividends'>) => {
    const current = instruments.get(key) ?? { key, ...seed, books: new Map(), dividends: [] };
    if (!current.name || current.name === current.ticker) current.name = seed.name || current.name;
    instruments.set(key, current);
    return current;
  };
  const bookOf = (instrument: Instrument, account: string) => {
    const current = instrument.books.get(account) ?? { opening: emptyEndpoint(), closing: emptyEndpoint(), events: [] };
    instrument.books.set(account, current);
    return current;
  };
  /** 現金及借貸：每個帳戶每種貨幣一格。 */
  const balances = new Map<string, { account: string; currency: string; borrowing: boolean; opening: Endpoint; closing: Endpoint; expected: Decimal; expectedHKD: Decimal; lastRate: Decimal | null }>();
  const balanceOf = (account: string, currency: string, borrowing: boolean) => {
    const key = [account, currency, borrowing].join('|');
    const current = balances.get(key) ?? { account, currency, borrowing, opening: emptyEndpoint(), closing: emptyEndpoint(), expected: ZERO, expectedHKD: ZERO, lastRate: null };
    balances.set(key, current);
    return current;
  };
  const add = (target: Endpoint, quantity: Decimal, local: Decimal, hkd: Decimal | null) => {
    target.quantity += quantity; target.local += local; target.hkd = target.hkd === null || hkd === null ? null : target.hkd + hkd;
  };
  for (const [side, valuation] of [['opening', opening], ['closing', closing]] as const) {
    for (const { row, currency, quantity, local, hkd } of valuation?.rows ?? []) {
      if (isBorrowing(row) || row.assetType === 'cash') add(balanceOf(row.accountSource, currency, isBorrowing(row))[side], quantity, local, hkd);
      else add(bookOf(instrumentOf(instrumentKey({ ...row, currency }), { ticker: row.ticker || row.name, name: row.name, assetType: row.assetType, currency }), row.accountSource)[side], quantity, local, hkd);
    }
  }
  const rateOf = (currency: string, side: ValuationResult | null) => side?.rates[currency] ?? null;

  /* 二、把成交、轉移及公司行動逐宗歸入相關帳戶。 */
  const windowOf = (event: { at: number | null; date: string }, assetType: string, currency: string): boolean | null => {
    if (!timed) return null;
    const [inOpening, inClosing] = [openingMs!, closingMs!].map((at) => reflectedAt(event, at, assetType, currency));
    return inOpening === true || inClosing === false ? false : inOpening === null || inClosing === null ? null : true;
  };
  const push = (instrument: Instrument, event: PositionEvent) => bookOf(instrument, event.account).events.push(event);
  const seedOf = (entry: { ticker: string; name?: string; assetType: string }, currency: string) =>
    ({ ticker: entry.ticker, name: entry.name || entry.ticker, assetType: entry.assetType, currency });
  /** 在快照之後才補登的成交；數量不符時用以說明原因。 */
  const lateKeys = new Set<string>();
  for (const trade of trades) {
    const id = tradeEventKey(trade.input);
    const date = trade.date ?? '';
    const inWindow = trade.date ? windowOf({ at: trade.at, date: trade.date }, trade.input.assetType, trade.positionCurrency) : null;
    if (recordedLate(trade, openingMs, closingMs)) lateKeys.add(trade.key);
    // 期外成交只供日後追蹤，不可令本期歸因受影響。
    if (inWindow === false) continue;
    push(instrumentOf(trade.key, seedOf(trade.input, trade.positionCurrency)), {
      id, kind: trade.problem ? 'blocked' : trade.sign === 1 ? 'buy' : 'sell', date, at: trade.at, account: trade.account, quantity: trade.quantity,
      valueLocal: trade.problem ? null : trade.currency === trade.positionCurrency ? trade.gross : divide(trade.grossHKD, trade.positionRate),
      valueHKD: trade.grossHKD, feesHKD: trade.feesHKD, rate: trade.positionRate, pair: null, inWindow, trade, problem: trade.problem,
    });
    if (trade.problem || !trade.cash?.ticker) continue;
    // 以穩定幣等持倉結算：該持倉同時減少或增加，價值等於本宗成交的收付額。
    const settlement = { ticker: trade.cash.ticker, assetType: trade.input.assetType, currency: trade.cash.currency };
    push(instrumentOf(instrumentKey(settlement), seedOf(settlement, settlement.currency)), {
      id, kind: trade.sign === 1 ? 'sell' : 'buy', date, at: trade.at, account: trade.cash.account, quantity: absolute(trade.cash.local), valueLocal: absolute(trade.cash.local),
      valueHKD: absolute(trade.cash.amountHKD), feesHKD: ZERO, rate: trade.cash.local === ZERO ? ONE : divide(trade.cash.amountHKD, trade.cash.local), pair: null, inWindow, problem: null,
    });
  }
  const flowsByEvent = new Map(movements.filter((entry) => entry.classification === 'external').map((entry) => [entry.record.eventId, entry]));
  const inKind = new Set<string>();
  const pairs = new Map<string, PositionMoveInput[]>();
  for (const move of input.positionMoves ?? []) {
    if (move.kind === 'internal_transfer' && move.eventId) pairs.set(move.eventId, [...(pairs.get(move.eventId) ?? []), move]);
  }
  for (const move of input.positionMoves ?? []) {
    const currency = normalizeCurrencyCode(move.currency || '');
    const quantity = parseDecimal(move.quantity);
    const at = parseInstant(move.effectiveAt);
    const date = move.date && hongKongMidnight(move.date) !== null ? move.date : null;
    const flow = move.kind === 'external_transfer' && move.eventId ? flowsByEvent.get(move.eventId) : undefined;
    const inWindow = flow ? flow.inWindow : date === null ? null : windowOf({ at, date }, move.assetType, currency);
    if (inWindow === false) continue;
    const rate = date === null ? null : resolveFlowRate({ currency, fxRateToHKD: null }, date, input.fxRatesByDate).rate;
    const pair = move.eventId ? pairs.get(move.eventId) ?? [] : [];
    const paired = pair.length === 2 && sum(pair.map((entry) => parseDecimal(entry.quantity) ?? ONE)) === ZERO && instrumentKey(pair[0]) === instrumentKey(pair[1]) && pair[0].date === pair[1].date;
    const problem = date === null || quantity === null || quantity === ZERO ? 'move_invalid'
      : move.kind === 'manual_adjustment' ? 'manual_adjustment'
      : move.kind === 'position_created' ? 'position_added_without_trade'
      : move.kind === 'internal_transfer' ? (paired ? null : 'internal_transfer_unpaired')
      : move.kind === 'reward' ? (quantity > ZERO ? null : 'move_invalid')
      : !flow || (flow.amountHKD > ZERO) !== (quantity > ZERO) ? 'transfer_value_missing'
      : rate === null ? 'trade_fx_missing' : null;
    // 實物轉移的價值計入該項資產，不經現金結餘。
    if (flow && !problem) inKind.add(flow.record.eventId);
    const kind: EventKind = problem ? 'blocked' : move.kind === 'reward' ? 'reward'
      : move.kind === 'internal_transfer' ? (quantity! > ZERO ? 'move_in' : 'move_out') : quantity! > ZERO ? 'external_in' : 'external_out';
    push(instrumentOf(instrumentKey({ ...move, currency }), seedOf(move, currency)), {
      id: `move|${move.source}|${move.id}`, kind, date: date ?? '', at, account: move.accountSource, quantity: absolute(quantity ?? ZERO),
      valueLocal: flow && rate ? divide(absolute(flow.amountHKD), rate) : null, valueHKD: flow ? absolute(flow.amountHKD) : null, feesHKD: ZERO,
      rate, pair: move.eventId ?? null, inWindow, problem,
    });
  }
  for (const action of input.corporateActions ?? []) {
    const ratio = parseDecimal(action.ratio);
    const instrument = instruments.get(instrumentKey(action));
    if (action.kind !== 'split' || !instrument) continue;
    const inWindow = windowOf({ at: null, date: action.exDate }, action.assetType, action.currency);
    if (inWindow === false) continue;
    for (const account of instrument.books.keys()) {
      push(instrument, { id: `split|${action.id}|${account}`, kind: ratio !== null && ratio > ZERO ? 'split' : 'blocked', date: action.exDate, at: null, account, quantity: ratio ?? ONE,
        valueLocal: null, valueHKD: null, feesHKD: ZERO, rate: null, pair: null, inWindow, problem: ratio !== null && ratio > ZERO ? null : 'split_ratio_missing' });
    }
  }

  /* 三、以數量核對紀錄是否齊全；同日而沒有時間的事件，只在唯一解時採用。 */
  const reasonsByKey = new Map<string, Set<string>>();
  const flag = (key: string, reason: string) => reasonsByKey.set(key, (reasonsByKey.get(key) ?? new Set()).add(reason));
  const decisions = new Map<string, boolean>();
  const conflicted = new Set<string>();
  for (const instrument of instruments.values()) {
    for (const book of instrument.books.values()) {
      if (!timed) { flag(instrument.key, 'valuation_time_unknown'); continue; }
      if (book.opening.hkd === null || book.closing.hkd === null) { flag(instrument.key, 'endpoint_value_missing'); continue; }
      const blocked = book.events.filter((event) => event.kind === 'blocked' || event.problem);
      if (blocked.length) { blocked.forEach((event) => flag(instrument.key, event.problem!)); continue; }
      if (book.opening.quantity < ZERO || book.closing.quantity < ZERO) { flag(instrument.key, 'short_position'); continue; }
      const fixed = book.events.filter((event) => event.inWindow === true);
      const untimed = book.events.filter((event) => event.inWindow === null);
      const ties = (subset: PositionEvent[]) => {
        const rolled = rollQuantity(book.opening.quantity, [...fixed, ...subset]);
        return rolled !== null && absolute(rolled - book.closing.quantity) <= QUANTITY_TOLERANCE;
      };
      const chosen = uniqueSubset(untimed, ties);
      if (!chosen) {
        flag(instrument.key, untimed.length ? 'trade_timing_unknown' : rollQuantity(book.opening.quantity, fixed) === null ? 'sold_more_than_held' : 'quantity_mismatch');
        if (lateKeys.has(instrument.key)) flag(instrument.key, 'trade_recorded_late');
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
      if (event.inWindow === null && conflicted.has(event.id)) flag(instrument.key, 'trade_timing_unknown');
      else if (event.inWindow === null && decisions.has(event.id)) event.inWindow = decisions.get(event.id)!;
    }
    // 內部轉移的兩邊須同在期內，否則資產仍在途中。
    const moves = [...instrument.books.values()].flatMap((book) => book.events).filter((event) => event.inWindow && (event.kind === 'move_in' || event.kind === 'move_out'));
    for (const pair of new Set(moves.map((event) => event.pair))) {
      if (moves.filter((event) => event.pair === pair).length !== 2) flag(instrument.key, 'internal_transfer_unpaired');
    }
  }
  const usableTrade = (trade: ResolvedTrade, event: PositionEvent | undefined) => !trade.problem && event?.kind !== 'blocked' && event?.inWindow === true;
  const eventByTrade = new Map([...instruments.values()].flatMap((instrument) => [...instrument.books.values()].flatMap((book) => book.events.filter((event) => event.trade).map((event) => [event.trade!, event] as const))));
  const windowTrades = trades.filter((trade) => usableTrade(trade, eventByTrade.get(trade)));

  /* 四、收益、費用及現金結餘。 */
  const lineTotals = { dividend: ZERO, interest: ZERO, income: ZERO, movementFees: ZERO, transferCost: params.transitDelta };
  const causes: UnallocatedCause[] = [];
  const cause = (code: string, amount: Decimal, extra: Partial<UnallocatedCause> = {}) => { if (amount !== ZERO) causes.push({ code, amountHKD: toText(amount), ...extra }); };
  const entryNotes: string[] = [];
  const post = (account: string, currency: string, borrowing: boolean, local: Decimal, amountHKD: Decimal, rate: Decimal) => {
    const balance = balanceOf(account, currency, borrowing);
    balance.expected += local; balance.expectedHKD += amountHKD; balance.lastRate = rate;
  };
  for (const trade of windowTrades) {
    const cash = trade.cash!;
    if (!cash.ticker) post(cash.account, cash.currency, false, cash.local, cash.amountHKD, cash.local === ZERO ? trade.rate : divide(cash.amountHKD, cash.local));
  }
  const matchDividend = (movement: FlowMovement): Instrument | null => {
    const ticker = movement.record.incomeTicker?.trim();
    if (!ticker) return null;
    const found = [...instruments.values()].filter((entry) => entry.assetType !== 'cash' && canonicalCode(entry.ticker, entry.assetType, entry.currency) === canonicalCode(ticker, entry.assetType, entry.currency));
    // 期初前已清倉的資產仍可能在本期派息；同一代號對應多於一項資產時，不推測屬於哪一項。
    if (!found.length) return instrumentOf(instrumentKey({ ticker, assetType: 'stock', currency: movement.currency }), { ticker, name: ticker, assetType: 'stock', currency: movement.currency });
    return found.length === 1 ? found[0] : null;
  };
  const apply = (movement: FlowMovement) => {
    const { record, classification, local, amountHKD, currency, rate } = movement;
    if (inKind.has(record.eventId)) return;
    post(record.accountSource, currency, false, local, amountHKD, rate);
    if (classification === 'borrowing') post(record.accountSource, currency, true, -local, -amountHKD, rate);
    else if (classification === 'internal_transfer') lineTotals.transferCost += amountHKD;
    else if (classification === 'valuation_adjustment') cause('valuation_adjustment', amountHKD, { accountSource: record.accountSource, recordIds: [record.id] });
    else if (classification === 'fee' || classification === 'income') {
      if (record.incomeKind === 'interest') lineTotals.interest += amountHKD;
      else if (classification === 'fee') lineTotals.movementFees += amountHKD;
      else if (record.incomeKind === 'dividend') {
        lineTotals.dividend += amountHKD;
        const instrument = matchDividend(movement);
        if (instrument) { bookOf(instrument, record.accountSource); instrument.dividends.push({ account: record.accountSource, amountHKD }); }
      } else lineTotals.income += amountHKD;
    }
  };
  for (const movement of movements) if (movement.inWindow) apply(movement);
  const closingRateOf = (entry: { currency: string; opening: Endpoint; closing: Endpoint; lastRate: Decimal | null }) =>
    rateOf(entry.currency, closing) ?? (entry.closing.local !== ZERO && entry.closing.hkd !== null ? divide(entry.closing.hkd, entry.closing.local) : null)
      ?? entry.lastRate ?? rateOf(entry.currency, opening);
  // 只有日期而與快照同日的收益及費用，按現金結餘核對；唯一吻合才採用。
  const untimedMovements = timed ? movements.filter((entry) => entry.inWindow === null && !['external', 'internal_transfer'].includes(entry.classification) && !inKind.has(entry.record.eventId)) : [];
  for (const key of new Set(untimedMovements.map((entry) => `${entry.record.accountSource}|${entry.currency}`))) {
    const group = untimedMovements.filter((entry) => `${entry.record.accountSource}|${entry.currency}` === key);
    const balance = balanceOf(group[0].record.accountSource, group[0].currency, false);
    const gap = balance.closing.local - balance.opening.local - balance.expected;
    const chosen = uniqueSubset(group, (subset) => absolute(gap - sum(subset.map((entry) => entry.local))) < MONEY_TOLERANCE);
    if (chosen) chosen.forEach(apply);
    else {
      entryNotes.push('movement_timing_unknown');
      issues.push({ code: 'movement_timing_unknown', area: 'attribution', severity: 'review', accountSource: group[0].record.accountSource, recordIds: group.map((entry) => entry.record.id),
        message: '收益、費用或借還款與快照同日，但沒有生效時間，未能判斷是否屬於本期；有關差額列入未分配。' });
    }
  }
  const fx = { assets: ZERO, cash: ZERO, borrowing: ZERO };
  const gaps = new Map<string, Decimal>();
  for (const balance of balances.values()) {
    if (balance.opening.hkd === null || balance.closing.hkd === null) continue;
    const rate = closingRateOf(balance);
    const change = balance.closing.hkd - balance.opening.hkd - balance.expectedHKD;
    const gap = rate === null ? change : multiply(balance.closing.local - balance.opening.local - balance.expected, rate);
    fx[balance.borrowing ? 'borrowing' : 'cash'] += change - gap;
    gaps.set(balance.account, (gaps.get(balance.account) ?? ZERO) + gap);
  }
  for (const [accountSource, gap] of gaps) cause('balance_unreconciled', gap, { accountSource });
  for (const sameCurrency of [true, false]) {
    const group = windowTrades.filter((trade) => (trade.cash!.currency === trade.currency) === sameCurrency);
    const difference = sum(group.map((trade) => trade.cash!.amountHKD + BigInt(trade.sign) * trade.grossHKD + trade.feesHKD));
    cause(sameCurrency ? 'settlement_amount_difference' : 'settlement_rate_difference', difference, { recordIds: group.map((trade) => trade.id) });
  }

  /* 五、逐項資產計算，再按標準識別碼合併。 */
  const totals = { original: emptyPart(), added: emptyPart(), reduced: emptyPart(), closed: emptyPart() };
  let rewards = ZERO;
  const assets: Array<{ row: ReportV2AssetAttribution; result: Decimal | null }> = [];
  const verified = total !== null;
  for (const instrument of instruments.values()) {
    const books = [...instrument.books.entries()];
    const events = books.flatMap(([, book]) => book.events);
    const endpoint = (side: 'opening' | 'closing') => {
      const quantity = sum(books.map(([, book]) => book[side].quantity));
      const missing = books.some(([, book]) => book[side].hkd === null);
      return { quantity, local: sum(books.map(([, book]) => book[side].local)), hkd: missing ? null : sum(books.map(([, book]) => book[side].hkd!)) };
    };
    const [start, end] = [endpoint('opening'), endpoint('closing')];
    const active = events.filter((event) => event.inWindow);
    if (start.quantity === ZERO && end.quantity === ZERO && !events.length && !instrument.dividends.length) continue;
    const of = (kinds: EventKind[], field: 'valueHKD' | 'feesHKD') => sum(active.filter((event) => kinds.includes(event.kind)).map((event) => event[field] ?? ZERO));
    const change = start.hkd === null || end.hkd === null ? null : end.hkd - start.hkd;
    const distributions = sum(instrument.dividends.map((entry) => entry.amountHKD));
    const reasons = [...(reasonsByKey.get(instrument.key) ?? [])];
    const impliedRate = (side: ValuationResult | null, value: typeof end) => rateOf(instrument.currency, side) ?? (value.local !== ZERO && value.hkd !== null ? divide(value.hkd, value.local) : null);
    const lots = reasons.length ? null : runLots(instrument.books, { opening: impliedRate(opening, start), closing: impliedRate(closing, end) });
    if (lots && !lots.complete) reasons.push('internal_transfer_unpaired');
    const [purchases, sales, fees] = [of(['buy'], 'valueHKD'), of(['sell'], 'valueHKD'), of(['buy', 'sell'], 'feesHKD')];
    const netTransfer = of(['external_in'], 'valueHKD') - of(['external_out'], 'valueHKD');
    const flowsOnly = change === null ? null : change - purchases + sales - fees - netTransfer;
    const resolved = lots !== null && reasons.length === 0 && flowsOnly !== null;
    const result = resolved ? flowsOnly! + distributions : null;
    const closed = end.quantity === ZERO;
    if (resolved && verified) {
      addPart(totals.original, lots!.parts.original); addPart(totals.added, lots!.parts.added);
      addPart(closed ? totals.closed : totals.reduced, lots!.parts.sold);
      rewards += lots!.rewards;
    } else if (verified) cause('asset_unresolved', flowsOnly ?? ZERO, { ticker: instrument.ticker });
    const hadSplit = active.some((event) => event.kind === 'split');
    const traded = active.some((event) => event.kind === 'buy' || event.kind === 'sell');
    const adjustedStart = rollQuantity(start.quantity, active.filter((event) => event.kind === 'split' && event.account === books[0][0])) ?? start.quantity;
    const status: AssetTradeStatus = start.quantity === ZERO && end.quantity === ZERO ? (events.length ? 'round_trip' : 'distribution_only')
      : start.quantity === ZERO ? 'new' : closed ? 'closed' : end.quantity > adjustedStart ? 'added' : end.quantity < adjustedStart ? 'reduced' : 'held';
    if (!resolved && change !== null && looksLikeSplit(start, end)) reasons.push('possible_split');
    const common = start.quantity < end.quantity ? start.quantity : end.quantity;
    const estimated = resolved || hadSplit || common <= ZERO || start.hkd === null || end.hkd === null || reasons.includes('possible_split') ? null
      : share(end.hkd, common, end.quantity) - share(start.hkd, common, start.quantity);
    const showDetail = resolved && verified;
    const text = (value: Decimal) => (showDetail ? toText(value) : null);
    assets.push({
      result,
      row: {
        key: instrument.key, ticker: instrument.ticker, name: instrument.name, assetType: instrument.assetType, currency: instrument.currency, status,
        level: !resolved ? 'value_only' : verified ? 'full' : 'provisional',
        openingQuantity: toText(start.quantity), closingQuantity: toText(end.quantity),
        openingValueHKD: start.hkd === null ? null : toText(start.hkd), closingValueHKD: end.hkd === null ? null : toText(end.hkd),
        valueChangeHKD: change === null ? null : toText(change),
        purchasesHKD: text(purchases), salesHKD: text(sales), distributionsHKD: text(distributions), feesHKD: text(fees), netTransferHKD: text(netTransfer),
        resultHKD: text(result ?? ZERO), provisionalHKD: resolved && !verified ? toText(result!) : null,
        parts: showDetail ? {
          original: partText(lots!.parts.original), added: partText(lots!.parts.added),
          reduced: partText(closed ? emptyPart() : lots!.parts.sold), closed: partText(closed ? lots!.parts.sold : emptyPart()), rewardsHKD: toText(lots!.rewards),
        } : null,
        estimatedPriceEffectHKD: estimated === null ? null : toText(estimated),
        accounts: books.map(([accountSource, book]) => ({
          accountSource, openingQuantity: toText(book.opening.quantity), closingQuantity: toText(book.closing.quantity),
          resultHKD: showDetail ? toText((lots!.accountResults.get(accountSource) ?? ZERO) + sum(instrument.dividends.filter((entry) => entry.account === accountSource).map((entry) => entry.amountHKD))) : null,
        })),
        tradeIds: [...new Set(events.filter((event) => event.trade && event.inWindow !== false).map((event) => event.trade!.id))],
        reasons,
        notes: [
          ...(events.some((event) => decisions.has(event.id)) && resolved ? ['timing_resolved_by_quantity'] : []),
          ...(traded && active.some((event) => event.kind === 'move_in') ? ['transfer_carries_basis'] : []),
        ],
      },
    });
  }

  /* 六、與組合總損益核對；差額必須列明，不可併入任何一項。 */
  const batches = [totals.original, totals.added, totals.reduced, totals.closed];
  fx.assets += sum(batches.map((part) => part.fx));
  const tradeFees = -sum(batches.map((part) => part.fees));
  const fxTotal = fx.assets + fx.cash + fx.borrowing;
  const feeTotal = tradeFees + lineTotals.movementFees + lineTotals.transferCost;
  const unresolved = assets.filter((entry) => entry.row.level === 'value_only');
  const amounts: Array<[ReportV2AttributionLine['key'], Decimal, Partial<ReportV2AttributionLine>]> = [
    ...(['original', 'added', 'reduced', 'closed'] as const).map((key) => [key, totals[key].price, { netHKD: toText(netOf(totals[key])) }] as [typeof key, Decimal, Partial<ReportV2AttributionLine>]),
    ['fx', fxTotal, { parts: [['assets', fx.assets], ['cash', fx.cash], ['borrowing', fx.borrowing]].map(([key, amount]) => ({ key: key as string, amountHKD: toText(amount as Decimal) })) }],
    ['dividend', lineTotals.dividend, {}],
    ['interest', lineTotals.interest, {}],
    ['fees', feeTotal, { parts: [['trades', tradeFees], ['records', lineTotals.movementFees], ['transfers', lineTotals.transferCost]].map(([key, amount]) => ({ key: key as string, amountHKD: toText(amount as Decimal) })) }],
    ['income_unclassified', lineTotals.income, {}],
    ['rewards', rewards, {}],
  ];
  const explained = sum(amounts.map(([, amount]) => amount));
  if (verified) {
    // 按構造應為零；如不為零，必須如實列為來源不明，不可當作尾差。
    const known = sum(causes.map((entry) => decimal(entry.amountHKD)));
    cause('unidentified', total! - explained - known);
  }
  const unallocated = verified ? total! - explained : null;
  const status = !verified ? 'not_reconciled'
    : unresolved.length === 0 && absolute(unallocated!) < MONEY_TOLERANCE && causes.every((entry) => absolute(decimal(entry.amountHKD)) < MONEY_TOLERANCE) ? 'reconciled' : 'partial';
  const lineReasons = verified ? (unresolved.length ? ['some_assets_unresolved'] : []) : params.totalReasons;
  const magnitude = (value: Decimal | null) => (value === null ? -ONE : absolute(value));
  assets.sort((left, right) => (magnitude(right.result) > magnitude(left.result) ? 1 : magnitude(right.result) < magnitude(left.result) ? -1 : left.row.key.localeCompare(right.row.key)));
  const ranked = assets.filter((entry) => entry.row.level === 'full');
  for (const { row } of unresolved) {
    issues.push({ code: 'asset_attribution_incomplete', area: 'attribution', severity: 'review', message: `${row.name}：成交或數量資料未能核對，只列市值變化，不計算貢獻。`, recordIds: row.tradeIds });
  }
  if (verified && status === 'partial') issues.push({ code: 'attribution_unallocated', area: 'attribution', severity: 'review', message: '損益歸因有未分配項目，已與組合總損益核對並另行列出。', amountHKD: toText(unallocated!) });

  return {
    attribution: {
      status, lotMethod: 'fifo_opening_first',
      totalHKD: verified ? toText(total!) : null,
      explainedHKD: verified ? toText(explained) : null,
      unallocatedHKD: unallocated === null ? null : toText(unallocated),
      lines: amounts.map(([key, amount, extra]) => ({ key, amountHKD: verified ? toText(amount) : null, ...(verified ? extra : {}), reasons: lineReasons })),
      unallocatedCauses: verified ? causes.sort((left, right) => (absolute(decimal(right.amountHKD)) > absolute(decimal(left.amountHKD)) ? 1 : -1)) : [],
      assets: assets.map((entry) => entry.row),
      topContributors: ranked.filter((entry) => entry.result! > ZERO).slice(0, TOP_COUNT).map((entry) => entry.row.key),
      topDetractors: ranked.filter((entry) => entry.result! < ZERO).slice(0, TOP_COUNT).map((entry) => entry.row.key),
      unresolvedCount: unresolved.length,
      tradeCount: windowTrades.length,
      reasons: [...new Set([...(verified ? [] : params.totalReasons), ...entryNotes])],
    },
    issues, trades, windowTrades, inKindEvents: inKind,
    instruments: assets.map(({ row }) => {
      const instrument = instruments.get(row.key)!;
      return {
        key: row.key, ticker: row.ticker, name: row.name, assetType: row.assetType, currency: row.currency,
        openingQuantity: decimal(row.openingQuantity), closingQuantity: decimal(row.closingQuantity),
        closingLocal: sum([...instrument.books.values()].map((book) => book.closing.local)),
        closingRate: rateOf(row.currency, closing), resolved: row.level !== 'value_only',
      };
    }),
  };
}

/** 成交在快照之後才登記，快照當時的數量便未必已反映這宗成交。 */
function recordedLate(trade: ResolvedTrade, openingMs: number | null, closingMs: number | null): boolean {
  const recorded = parseInstant(trade.input.recordedAt);
  if (recorded === null || trade.date === null || openingMs === null || closingMs === null) return false;
  const reflected = (valuationMs: number) => reflectedAt({ at: trade.at, date: trade.date! }, valuationMs, trade.input.assetType, trade.positionCurrency) === true;
  // 期初前成交而在期內才補登，或期內成交而在期末後才補登。
  return reflected(openingMs) ? recorded > openingMs && recorded <= closingMs : reflected(closingMs) && recorded > closingMs;
}

/** 數量與單價按相近比例反向變動，很可能是未有登記的拆股或合股。 */
function looksLikeSplit(start: Endpoint, end: Endpoint): boolean {
  if (start.quantity <= ZERO || end.quantity <= ZERO || !start.hkd || !end.hkd) return false;
  const quantityRatio = divide(end.quantity, start.quantity);
  const valueRatio = divide(end.hkd, start.hkd);
  return (quantityRatio >= decimal('1.9') || quantityRatio <= decimal('0.53')) && valueRatio > decimal('0.6') && valueRatio < decimal('1.67');
}
