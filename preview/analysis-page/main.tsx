import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import '../../src/styles/global.css';
import { TopBarProvider } from '../../src/layout/TopBarContext';
import { AnalysisPage } from '../../src/pages/AnalysisPage';
import { buildMonthlyFactsV2 } from '../../src/lib/reportV2/buildFacts.js';
import { phase4Demos, regenerationDemo } from '../report-v2/phase4Scenarios';
import { v2Session } from '../report-v2/sessions';
import { control } from './fakeFirebase';

const [original] = phase4Demos();
const revised = regenerationDemo();
const row = (demo: typeof original, revision: number, generationJobId?: string) => {
  const { id: _id, ...session } = v2Session(`monthly-2026-11-r000${revision}`, demo.input, revision, '【本月一句總結】\n（示範正文）', demo.facts);
  return { ...session, ...(generationJobId ? { generationJobId } : {}) };
};
const view = (demo: typeof original) => ({ monthKey: '2026-11', label: '2026年11月', review: { monthKey: '2026-11', version: 1, annotations: {}, confirmations: [] }, facts: buildMonthlyFactsV2(demo.input), records: [], history: [] });

(window as unknown as { __check: unknown }).__check = { ...control, first: row(original, 1), second: (jobId: string) => row(revised, 2, jobId), view: view(revised) };
if (!location.hash.includes('empty')) control.set('analysisSessions', { 'monthly-2026-11-r0001': row(original, 1) });
if (location.hash.includes('fail')) control.fail('analysisSessions', true);
if (location.hash.includes('hold')) control.hold('analysisSessions', true);

createRoot(document.getElementById('root')!).render(<StrictMode><TopBarProvider><AnalysisPage /></TopBarProvider></StrictMode>);
