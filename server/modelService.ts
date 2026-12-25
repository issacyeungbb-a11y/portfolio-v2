/**
 * 模型服務本身的失敗（超額、繁忙、拒答、逾時等）。
 * 只由直接呼叫模型的程式拋出；計算、資料庫及權限錯誤不會變成此類，亦不可當作模型失敗處理。
 */
export type ModelFailureReason =
  | 'model_timeout' | 'model_quota' | 'model_busy' | 'model_auth' | 'model_request_rejected'
  | 'model_refused' | 'model_empty' | 'model_incomplete' | 'model_unreachable' | 'model_not_configured';

export const MODEL_FAILURE_TEXT: Record<ModelFailureReason, string> = {
  model_timeout: '分析模型回應逾時',
  model_quota: '分析模型額度不足或已達使用上限',
  model_busy: '分析模型服務繁忙或暫時中斷',
  model_auth: '分析模型的存取憑證無效或沒有權限',
  model_request_rejected: '分析模型不接受這次請求',
  model_refused: '分析模型未完成回應，原因是拒絕回答',
  model_empty: '分析模型沒有回傳內容',
  model_incomplete: '模型未完成回應，未儲存截斷報告',
  model_unreachable: '未能連接分析模型服務',
  model_not_configured: '未設定分析模型服務',
};

/** 對瀏覽器的狀態碼。供應商的 401 及 403 不可原樣交回，以免被當作存取碼錯誤。 */
const RESPONSE_STATUS: Partial<Record<ModelFailureReason, number>> = { model_timeout: 504, model_quota: 503, model_busy: 503, model_not_configured: 503 };

export class ModelServiceError extends Error {
  readonly reason: ModelFailureReason;
  readonly status: number;

  constructor(reason: ModelFailureReason, cause?: unknown) {
    super(`${MODEL_FAILURE_TEXT[reason]}。`, cause === undefined ? undefined : { cause });
    // 沿用「TimeoutError」名稱，原有以名稱分辨逾時的程式照常運作。
    this.name = reason === 'model_timeout' ? 'TimeoutError' : 'ModelServiceError';
    this.reason = reason;
    this.status = RESPONSE_STATUS[reason] ?? 502;
  }
}

/** 按供應商的狀態碼及錯誤類別分類；原文只用作分辨，不會顯示或寫入紀錄。 */
export function modelHttpFailure(status: number, payload: unknown): ModelServiceError {
  const error = (payload as { error?: { type?: unknown; status?: unknown; message?: unknown } } | null)?.error;
  const text = [error?.type, error?.status, error?.message].filter((part) => typeof part === 'string').join(' ');
  const reason: ModelFailureReason =
    status === 402 || /credit balance|spending cap|billing_error|usage limit|insufficient.{0,20}(?:credit|quota|fund)/i.test(text) ? 'model_quota'
      : status === 429 ? 'model_quota'
        : status === 401 || status === 403 || /api key not valid|invalid api key/i.test(text) ? 'model_auth'
          : status === 408 || status === 504 ? 'model_timeout'
            : status >= 500 ? 'model_busy'
              : 'model_request_rejected';
  console.warn('[modelService] model request failed', { status, reason });
  return new ModelServiceError(reason);
}

const isAbort = (error: unknown) => error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');

/** 只承認模型服務本身的失敗；其他錯誤一律回傳 null，由呼叫者照常拋出。 */
export function modelFailureOf(error: unknown): ModelFailureReason | null {
  if (error instanceof ModelServiceError) return error.reason;
  return isAbort(error) ? 'model_timeout' : null;
}

/** 包裹一次網絡請求：逾時及連線失敗在此定性，其餘錯誤不經此處。 */
export async function modelFetch(send: () => Promise<Response>): Promise<{ response: Response; payload: unknown }> {
  let response: Response;
  let body: string;
  try {
    response = await send();
    body = await response.text();
  } catch (error) {
    throw error instanceof ModelServiceError ? error : new ModelServiceError(isAbort(error) ? 'model_timeout' : 'model_unreachable', error);
  }
  let payload: unknown = null;
  try { payload = JSON.parse(body); } catch { /* 並非有效格式，由下面按狀態處理。 */ }
  if (!response.ok) throw modelHttpFailure(response.status, payload);
  if (payload === null || typeof payload !== 'object') throw new ModelServiceError('model_unreachable');
  return { response, payload };
}
