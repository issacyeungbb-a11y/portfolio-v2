import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { callPortfolioFunction, PortfolioFunctionHttpError } from '../../lib/api/vercelFunctions';
import { planCryptoAdjustment } from '../../lib/cryptoMovements';
import type { CryptoManagementResponse, CryptoManagementState, CryptoPosition } from '../../types/cryptoManagement';

const number = (n: number) => new Intl.NumberFormat('zh-HK', { maximumFractionDigits: 18 }).format(n);
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Hong_Kong', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
type Props = { state: CryptoManagementState; position: CryptoPosition; onUpdated: (data: CryptoManagementResponse, message?: string) => void; onClose: () => void };
/** Set a balance to the quantity shown on the platform, e.g. after contract gains or losses. */
export function CryptoAdjustDialog({ state, position, onUpdated, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const request = useRef<Record<string, unknown> | null>(null);
  const [quantity, setQuantity] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { dialog.current?.showModal(); field.current?.focus(); }, []);
  const adjustment = useMemo(() => ({ positionId: position.id, quantity: Number(quantity), note: note.trim() }), [position.id, quantity, note]);
  const preview = useMemo(() => {
    if (quantity.trim() === '') return { leg: null, error: '請填寫平台目前顯示的數量。' };
    try { return { leg: planCryptoAdjustment(state, adjustment, state.version + 1, today()).entry.legs[0], error: '' }; }
    catch (e) { return { leg: null, error: e instanceof Error ? e.message : '請填寫有效數量。' }; }
  }, [state, adjustment, quantity]);
  async function close() {
    if (submitting.current) return;
    if (!request.current) { onClose(); return; }
    submitting.current = true; setBusy(true); setError('');
    try { onUpdated(await callPortfolioFunction('crypto-management', { action: 'read' }) as CryptoManagementResponse); onClose(); }
    catch { setError('未能核對儲存結果，請重試原筆修改，或再次取消以核對持倉。'); }
    finally { submitting.current = false; setBusy(false); }
  }
  async function submit(e: FormEvent) {
    e.preventDefault(); if (submitting.current || (!request.current && !preview.leg)) return;
    submitting.current = true; setBusy(true); setError('');
    try {
      request.current ??= { action: 'adjust-position', expectedVersion: state.version, operationId: crypto.randomUUID(), adjustment };
      setPending(true);
      const result = await callPortfolioFunction('crypto-management', request.current) as CryptoManagementResponse;
      request.current = null; onUpdated(result, `已人手修改 ${position.custodian} ${position.symbol} 數量，紀錄已存入「Crypto 變動」。`); onClose();
    } catch (e) {
      if (e instanceof PortfolioFunctionHttpError && e.status >= 400 && e.status < 500 && e.status !== 429) {
        request.current = null; setPending(false);
        if (e.status === 409) {
          try { onUpdated(await callPortfolioFunction('crypto-management', { action: 'read' }) as CryptoManagementResponse); } catch { /* The user can still refresh after a failed read. */ }
        }
        setError(e.message.split(/（(?:POST|GET) /)[0] + ' 請核對數量後再儲存。');
      } else setError('暫時未能確認儲存結果。請重試原筆修改，系統會避免重複記錄。');
    } finally { submitting.current = false; setBusy(false); }
  }
  return <dialog ref={dialog} className="cm-dialog" aria-labelledby="cm-adjust-title" onCancel={e => { e.preventDefault(); void close(); }}>
    <form onSubmit={e => void submit(e)}>
      <header><h2 id="cm-adjust-title">人手修改數量</h2><button type="button" aria-label="關閉人手修改" disabled={busy} onClick={() => void close()}>×</button></header>
      <p className="cm-reward-context"><strong>{position.custodian} · {position.symbol}</strong><span>{position.status}{position.network ? ` · ${position.network}` : ''}</span></p>
      <fieldset disabled={busy || pending} className="cm-add-fields">
        <p className="cm-caption">直接填寫平台目前顯示的總數量。系統會更新持倉，並在往來紀錄註明為「人手修改」；不影響本金及資金紀錄。</p>
        <div className="cm-form-grid"><label>目前數量<input readOnly value={number(position.quantity)} /></label><label>新數量（{position.symbol}）<input ref={field} required type="number" min="0" step="any" value={quantity} onChange={e => setQuantity(e.target.value)} /></label></div>
        <label className="cm-reason">備註（選填）<textarea maxLength={200} value={note} onChange={e => setNote(e.target.value)} placeholder="例如：合約平倉後更新" /></label>
      </fieldset>
      {preview.leg && <div className="cm-movement-preview" aria-label="人手修改預覽"><strong>儲存後的數量</strong><p>{number(preview.leg.before)} <span className={preview.leg.delta > 0 ? 'cm-positive' : 'cm-negative'}>{preview.leg.delta > 0 ? '+' : '−'}{number(Math.abs(preview.leg.delta))}</span> → <strong>{number(preview.leg.after)} {position.symbol}</strong></p></div>}
      {!preview.leg && !pending && <p className="cm-caption" role="status">{preview.error}</p>}
      {error && <p className="cm-alert cm-alert-error" role="alert">{error}</p>}
      <footer><button type="button" className="button button-secondary" disabled={busy} onClick={() => void close()}>取消</button><button className="button button-primary" disabled={busy || (!pending && !preview.leg)}>{busy ? '正在儲存…' : pending ? '重試原筆修改' : '確認修改並記錄'}</button></footer>
    </form>
  </dialog>;
}
