import { waitUntil } from '@vercel/functions';
import { readJsonBody, sendJson, type ApiRequest, type ApiResponse } from '../server/apiShared.js';
// Runtime note:
// This API route executes `../server/scheduledAnalysis.js` on Vercel today.
// Keep `server/scheduledAnalysis.ts` and `server/scheduledAnalysis.js` fully in sync
// until the runtime build path is consolidated into a single maintained source.
import {
  getScheduledAnalysisErrorResponse,
} from '../server/scheduledAnalysis.js';
import { getMonthlyAnalysisJob, isMonthlyJobId, runMonthlyAnalysisJob, startMonthlyAnalysisJob } from '../server/monthlyAnalysisJobs.js';
import { SETTINGS_ACTIONS } from '../src/lib/reportV2/settings.js';
import { changeReportSettings, getMonthlyFlowReviewView, getReportSettingsView, isReportV2Enabled, parseMonth, ReportV2Error, updateMonthlyReview } from '../server/monthlyReportV2.js';
import {
  getPortfolioAccessErrorResponse,
  isPortfolioAccessError,
  requirePortfolioAccess,
} from '../server/requirePortfolioAccess.js';

interface MonthlyRequestBody { jobId?: unknown; reportVersion?: unknown; month?: unknown; action?: unknown; expectedVersion?: unknown }

function requireReportV2() {
  if (!isReportV2Enabled()) throw new ReportV2Error('新版月報尚未啟用。', 400);
}

export default async function handler(request: ApiRequest, response: ApiResponse) {
  const route = '/api/cron-monthly-analysis';

  response.setHeader('Cache-Control', 'no-store');
  if (request.method !== 'POST' && request.method !== 'GET') {
    sendJson(response, 405, {
      ok: false,
      route,
      message: 'Method not allowed',
    });
    return;
  }

  try {
    await requirePortfolioAccess(request, route);
    if (request.method === 'GET') {
      const query = new URL(request.url ?? route, 'https://portfolio.local').searchParams;
      if (query.has('review')) {
        requireReportV2();
        sendJson(response, 200, { ok: true, route, view: await getMonthlyFlowReviewView(query.get('review')) });
        return;
      }
      if (query.has('settings')) {
        requireReportV2();
        sendJson(response, 200, { ok: true, route, settings: await getReportSettingsView(query.get('settings')) });
        return;
      }
      const jobId = query.get('jobId') ?? undefined;
      if (jobId && !isMonthlyJobId(jobId)) {
        sendJson(response, 400, { ok: false, route, message: '月報工作編號無效。' });
        return;
      }
      const job = await getMonthlyAnalysisJob(jobId);
      sendJson(response, jobId && !job ? 404 : 200, { ok: !jobId || Boolean(job), route, job,
        ...(!job && jobId ? { message: '找不到月報工作。' } : {}) });
      return;
    }
    const body = await readJsonBody(request) as MonthlyRequestBody | null;
    const wantsV2 = body?.reportVersion !== undefined || body?.month !== undefined || body?.action !== undefined;
    if (wantsV2) {
      requireReportV2();
      if (body!.reportVersion !== 2) throw new ReportV2Error('月報版本無效。');
      if (SETTINGS_ACTIONS.includes(body!.action as string)) {
        const settings = await changeReportSettings(body!.month, body as Parameters<typeof changeReportSettings>[1], body!.expectedVersion);
        sendJson(response, 200, { ok: true, route, settings });
        return;
      }
      if (body!.action !== undefined) {
        const view = await updateMonthlyReview(body!.month, body as Parameters<typeof updateMonthlyReview>[1], body!.expectedVersion);
        sendJson(response, 200, { ok: true, route, view });
        return;
      }
    }
    if (body?.jobId !== undefined && !isMonthlyJobId(body.jobId)) {
      sendJson(response, 400, { ok: false, route, message: '月報工作編號無效。' });
      return;
    }
    const { job, shouldRun } = await startMonthlyAnalysisJob(
      body?.jobId as string | undefined, undefined, wantsV2 ? { monthKey: parseMonth(body!.month, Date.now()) } : undefined,
    );
    if (shouldRun) waitUntil(runMonthlyAnalysisJob(job));
    sendJson(response, 202, { ok: true, route, job });
  } catch (error) {
    if (isPortfolioAccessError(error)) {
      const authError = getPortfolioAccessErrorResponse(error, route);
      sendJson(response, authError.status, authError.body);
      return;
    }

    if (error instanceof ReportV2Error) {
      sendJson(response, error.status, { ok: false, route, message: error.message });
      return;
    }

    const formatted = getScheduledAnalysisErrorResponse(error, route);
    sendJson(response, formatted.status, formatted.body);
  }
}
