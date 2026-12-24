import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { decimal, divide, multiply, parseDecimal, roundTo, sum, toFixedText, toText } from '../src/lib/reportV2/decimal.ts';
import { canonicalJson, digestOf, sha256 } from '../src/lib/reportV2/digest.ts';
import { buildMonthPeriod, hongKongMidnight, parseInstant, previousCompleteMonth, resolveReportMonth, toHongKongIso } from '../src/lib/reportV2/period.ts';
import { linkReturns, modifiedDietz, moneyWeighted, timeWeighted } from '../src/lib/reportV2/returns.ts';

test('十進位運算不受浮點誤差影響，並拒絕無效輸入', () => {
  assert.equal(toText(sum([decimal(0.1), decimal(0.2)])), '0.3');
  assert.equal(toText(multiply(decimal('0.00000001'), decimal('123456789.12345678'))), '1.234567891234567800'.replace(/0+$/, ''));
  assert.equal(toText(decimal(1e-7)), '0.0000001');
  assert.equal(toText(decimal('1.5e3')), '1500');
  assert.equal(toFixedText(decimal('-1234567.005'), 2), '-1,234,567.01');
  assert.equal(toFixedText(decimal('-0.001'), 2), '0.00');
  assert.equal(toFixedText(decimal('12.3'), 2, { sign: true }), '+12.30');
  assert.equal(toText(roundTo(divide(decimal(1), decimal(3)), 4)), '0.3333');
  for (const invalid of [null, undefined, '', ' ', 'abc', '1,000', NaN, Infinity, {}, '1e999']) assert.equal(parseDecimal(invalid), null);
  assert.throws(() => divide(decimal(1), 0n));
});

test('輸入摘要與標準 SHA-256 一致，且不受欄位次序影響', () => {
  for (const text of ['', 'abc', '香港時間資金流水', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'y'.repeat(1000)]) {
    assert.equal(sha256(text), createHash('sha256').update(text).digest('hex'));
  }
  assert.equal(digestOf({ b: 1, a: [1, { d: 2, c: undefined }] }), digestOf({ a: [1, { d: 2 }], b: 1 }));
  assert.notEqual(digestOf({ a: 1 }), digestOf({ a: '1' }));
  assert.equal(canonicalJson([undefined]), '[null]');
});

test('月份以香港時間計，含首不含尾，並只接受已完結月份', () => {
  const february = buildMonthPeriod('2028-02');
  assert.equal(february.days, 29);
  assert.equal(february.startAt, '2028-02-01T00:00:00+08:00');
  assert.equal(february.endAt, '2028-03-01T00:00:00+08:00');
  assert.equal(february.lastDate, '2028-02-29');
  assert.equal(buildMonthPeriod('2026-12').nextStartDate, '2027-01-01');
  assert.equal(previousCompleteMonth(Date.parse('2026-11-30T15:59:59Z')), '2026-10');
  assert.equal(previousCompleteMonth(Date.parse('2026-11-30T16:00:00Z')), '2026-11');
  const now = Date.parse('2026-12-24T00:00:00Z');
  assert.equal(resolveReportMonth(undefined, now), '2026-11');
  assert.equal(resolveReportMonth('2025-03', now), '2025-03');
  for (const invalid of ['2026-12', '2027-01', '2026-13', '2026-1', '../x', 202611]) assert.throws(() => resolveReportMonth(invalid, now));
  assert.equal(hongKongMidnight('2026-02-30'), null);
  assert.equal(parseInstant('2026-11-01'), null);
  assert.equal(parseInstant('2026-11-01T06:00:00'), null);
  assert.equal(toHongKongIso(parseInstant('2026-10-31T22:00:00Z')!), '2026-11-01T06:00:00+08:00');
});

test('回報公式：分段相乘、日近似、缺少估值及唯一解判斷', () => {
  const at = (day: number, hour = 0) => (day * 24 + hour) * 3_600_000;
  const linked = linkReturns([{ start: decimal(100), end: decimal(110) }, { start: decimal(220), end: decimal(198) }]);
  assert.ok(linked.ok && toText(linked.value) === '-0.01');
  assert.deepEqual(linkReturns([{ start: 0n, end: decimal(1) }]), { ok: false, reason: 'denominator_not_positive' });

  const exact = timeWeighted([{ at: at(0), value: decimal(100) }, { at: at(15), value: decimal(110) }, { at: at(30), value: decimal(198) }],
    [{ at: at(15) + 1000, exact: true, amount: decimal(110) }]);
  assert.ok(exact.ok && !exact.approximate && toText(exact.value) === '-0.01');

  // 日近似：第 15 日由 100 升至 210，當中 100 為入金，即日內回報 10%。
  const daily = timeWeighted([{ at: at(0), value: decimal(100) }, { at: at(15, 6), value: decimal(100) }, { at: at(16, 6), value: decimal(210) }, { at: at(30), value: decimal(231) }],
    [{ at: at(15, 12), exact: false, amount: decimal(100) }]);
  assert.ok(daily.ok && daily.approximate && toText(daily.value) === '0.21');

  const missing = timeWeighted([{ at: at(0), value: decimal(100) }, { at: at(30), value: decimal(210) }], [{ at: at(15), exact: true, amount: decimal(100) }]);
  assert.ok(!missing.ok && missing.reason === 'valuation_missing_at_flow');

  assert.deepEqual(modifiedDietz(decimal(100), decimal(0), [{ amount: decimal(-200), weight: decimal('0.5') }]), { ok: false, reason: 'denominator_not_positive' });
  // 先提款後入金會令現金流多次轉向；只要實際上只有一個解，仍可計算。
  const alternating = moneyWeighted(decimal(1000), decimal(1010), [{ amount: decimal(-200), weight: decimal('0.8') }, { amount: decimal(200), weight: decimal('0.2') }]);
  assert.ok(alternating.ok);
  assert.deepEqual(moneyWeighted(decimal(100), decimal(-150), [{ amount: decimal(-250), weight: decimal('0.5') }]), { ok: false, reason: 'closing_not_positive' });
  // 以 y = ∛x 計，(y − 1)(y − 1.1)(y − 1.2) = 0 有三個正數解。
  assert.deepEqual(moneyWeighted(decimal(100), decimal(132), [
    { amount: decimal(-330), weight: divide(decimal(2), decimal(3)) }, { amount: decimal(362), weight: divide(decimal(1), decimal(3)) },
  ]), { ok: false, reason: 'irr_no_unique_solution' });
});
