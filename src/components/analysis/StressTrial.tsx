import { useState } from 'react';
import { decimal, multiply, parseDecimal, toText, ZERO } from '../../lib/reportV2/decimal.js';
import { RISK_THEMES } from '../../lib/reportV2/exposure.js';
import { toolsFor } from '../../lib/reportV2/present.js';
import { stressLine, themeLabels } from '../../lib/reportV2/presentPhase3.js';
import { DEMO_SCENARIOS, runStress, targetKey } from '../../lib/reportV2/stress.js';
import type { DisplayCurrency } from '../../types/portfolio';
import type { ReportFactsV2 } from '../../types/reportV2';
import type { ShockTarget, StressShock } from '../../types/reportV2Phase3';

/** 可調整跌幅的即時試算。與月報使用同一計算，只在畫面運算，不會保存。 */
export function StressTrial({ facts, displayCurrency }: { facts: ReportFactsV2; displayCurrency: DisplayCurrency }) {
  const demo = DEMO_SCENARIOS[0].shocks;
  const [percent, setPercent] = useState<Record<string, string>>(() => Object.fromEntries(demo.map((shock) => [targetKey(shock.target), toText(-multiply(decimal(shock.change), decimal(100)))])));
  const { risk } = facts;
  if (!risk || risk.status !== 'available') return null;
  // 示範資產、持有的底層資產及各主題；槓桿產品須按持有期建模，不在此提供。
  const targets = new Map<string, { label: string; target: ShockTarget }>();
  for (const { target } of demo) if (target.kind === 'asset') targets.set(targetKey(target), { label: target.name ?? target.ticker, target });
  for (const entry of risk.underlyings.filter((item) => item.opaque === null || item.opaque === 'fund_not_expanded').slice(0, 20)) {
    if (!targets.has(entry.key)) targets.set(entry.key, { label: entry.name, target: { kind: 'asset', ticker: entry.ticker, name: entry.name, assetType: entry.assetType, currency: entry.currency } });
  }
  for (const theme of RISK_THEMES) targets.set(`theme|${theme}`, { label: `${themeLabels[theme]}主題`, target: { kind: 'theme', theme } });
  const shocks = [...targets.entries()].flatMap(([key, { target }]): StressShock[] => {
    const value = parseDecimal(percent[key]);
    return value === null ? (percent[key] ? [{ target, change: 'invalid' }] : []) : value === ZERO ? [] : [{ target, change: toText(-multiply(value, decimal('0.01'))) }];
  });
  const line = shocks.length ? stressLine(runStress(risk, { id: 'trial', name: '試算損失', origin: 'user', shocks }), toolsFor(facts, displayCurrency)) : null;
  return (
    <section className="analysis-report-section-block" data-section="stressTrial">
      <h3>壓力試算</h3>
      <p className="table-hint">可自行更改假設跌幅，結果即時計算，不會保存，亦沒有預測機率。其他價格、匯率及借貸視為不變。</p>
      <div className="flow-review-fields">
        {[...targets.entries()].map(([key, { label }]) => (
          <label className="form-field" key={key}><span>{label} 跌幅%</span>
            <input type="number" min="0" max="100" step="any" value={percent[key] ?? ''} onChange={(event) => setPercent({ ...percent, [key]: event.target.value })} /></label>
        ))}
      </div>
      {line ? <dl className="report-v2-lines"><div data-line="stress-trial"><dt>{line.label}</dt><dd><strong>{line.value}</strong><span>{line.note}</span></dd></div></dl> : <p className="status-message">請填寫最少一項跌幅。</p>}
    </section>
  );
}
