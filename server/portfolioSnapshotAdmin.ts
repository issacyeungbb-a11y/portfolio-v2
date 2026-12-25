import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';

import { getFirebaseAdminDb } from './firebaseAdmin.js';
import { fetchLiveFxRatesWithStatus } from './updatePrices.js';
import { withRetry } from './retry.js';
import { convertToHKDValue } from '../src/lib/currency.js';
import {
  applyAccountValuationOverride,
  normalizeAccountValuationOverride,
} from '../src/lib/portfolio/accountValuationOverride.js';
import { buildFlowCapture, buildHoldingCaptureFields } from '../src/lib/reportV2/captureFields.js';
import { hongKongDate, parseInstant, shiftDate } from '../src/lib/reportV2/period.js';
import type { FxRates } from '../src/types/fxRates';
import type { AssetType, PortfolioAssetInput } from '../src/types/portfolio';

const SHARED_PORTFOLIO_COLLECTION = 'portfolio';
const SHARED_PORTFOLIO_DOC_ID = 'app';

type AdminPortfolioAsset = PortfolioAssetInput & {
  priceAsOf?: string;
  lastPriceUpdatedAt?: string;
  archivedAt?: string;
  /** 每日更新價格時保存的報價來源，用以核實代號是否公開。 */
  priceSourceName?: string;
  priceSourceUrl?: string;
};

function normalizeAssetType(value: unknown): AssetType {
  if (value === 'stock' || value === 'etf' || value === 'bond' || value === 'crypto' || value === 'cash') {
    return value;
  }

  return 'stock';
}

function getHongKongDateKey(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function validateDailySnapshotId(snapshotId: string) {
  if (!snapshotId) {
    throw new Error('snapshotId is required，必須使用 daily-YYYY-MM-DD 格式');
  }

  if (!/^daily-\d{4}-\d{2}-\d{2}$/.test(snapshotId)) {
    throw new Error('snapshotId is required，必須使用 daily-YYYY-MM-DD 格式');
  }
}

function normalizeAssetInput(value: Record<string, unknown>): AdminPortfolioAsset {
  const lastPriceUpdatedAt =
    value.lastPriceUpdatedAt instanceof Timestamp
      ? value.lastPriceUpdatedAt.toDate().toISOString()
      : typeof value.lastPriceUpdatedAt === 'string'
        ? value.lastPriceUpdatedAt
        : undefined;
  const priceAsOf =
    value.priceAsOf instanceof Timestamp
      ? value.priceAsOf.toDate().toISOString()
      : typeof value.priceAsOf === 'string'
        ? value.priceAsOf
        : undefined;
  const archivedAt =
    value.archivedAt instanceof Timestamp
      ? value.archivedAt.toDate().toISOString()
      : typeof value.archivedAt === 'string'
        ? value.archivedAt
        : undefined;

  return {
    name: typeof value.name === 'string' ? value.name : '',
    symbol: typeof value.symbol === 'string' ? value.symbol : '',
    assetType: normalizeAssetType(value.assetType),
    accountSource:
      value.accountSource === 'Futu' ||
      value.accountSource === 'IB' ||
      value.accountSource === 'Crypto' ||
      value.accountSource === 'Other'
        ? value.accountSource
        : 'Other',
    currency: typeof value.currency === 'string' ? value.currency : 'USD',
    quantity: typeof value.quantity === 'number' ? value.quantity : 0,
    averageCost: typeof value.averageCost === 'number' ? value.averageCost : 0,
    currentPrice: typeof value.currentPrice === 'number' ? value.currentPrice : 0,
    managedCrypto: value.managedCrypto === true,
    managedManualPrice: value.managedManualPrice === true,
    managedCryptoLiability: value.managedCryptoLiability === true,
    priceAsOf,
    lastPriceUpdatedAt,
    archivedAt,
    ...(typeof value.priceSourceName === 'string' ? { priceSourceName: value.priceSourceName } : {}),
    ...(typeof value.priceSourceUrl === 'string' ? { priceSourceUrl: value.priceSourceUrl } : {}),
  };
}

/**
 * 讀取已持久化到 Firestore 的匯率（由 cron 主流程寫入）。
 * 優先讓 snapshot 使用與主流程相同的匯率，避免兩者不一致。
 */
export async function readPersistedFxRates(maxAgeMs = 24 * 60 * 60 * 1000): Promise<FxRates | null> {
  try {
    const db = getFirebaseAdminDb();
    const docSnap = await db
      .collection(SHARED_PORTFOLIO_COLLECTION)
      .doc(SHARED_PORTFOLIO_DOC_ID)
      .get();
    const data = docSnap.data()?.fxRates as Record<string, unknown> | undefined;
    if (!data) return null;
    const updatedAtRaw = data.updatedAt;
    const updatedAt =
      typeof updatedAtRaw === 'string'
        ? new Date(updatedAtRaw)
        : updatedAtRaw instanceof Timestamp
          ? updatedAtRaw.toDate()
          : null;
    if (!updatedAt || Number.isNaN(updatedAt.getTime()) || Date.now() - updatedAt.getTime() > maxAgeMs) {
      return null;
    }
    const USD = typeof data.USD === 'number' && data.USD > 0 ? data.USD : null;
    const JPY = typeof data.JPY === 'number' && data.JPY > 0 ? data.JPY : null;
    const HKD = typeof data.HKD === 'number' && data.HKD > 0 ? data.HKD : 1;
    if (!USD || !JPY) return null;
    return { USD, JPY, HKD };
  } catch {
    return null;
  }
}

/**
 * P0-3: 加入 withRetry 保護，Firestore transient error 最多重試 3 次。
 */
export async function readAdminPortfolioAssets(
  options: { applyAccountValuationOverrides?: boolean } = {},
) {
  return withRetry(
    async () => {
      const db = getFirebaseAdminDb();
      const portfolioRef = db
        .collection(SHARED_PORTFOLIO_COLLECTION)
        .doc(SHARED_PORTFOLIO_DOC_ID);
      const [snapshot, overrideDocument] = await Promise.all([
        portfolioRef.collection('assets').get(),
        options.applyAccountValuationOverrides
          ? portfolioRef.collection('accountValuationOverrides').doc('Crypto').get()
          : Promise.resolve(null),
      ]);
      const assets = snapshot.docs
        .map((document) => ({
          id: document.id,
          ...normalizeAssetInput(document.data() as Record<string, unknown>),
        }))
        .filter((asset) => !asset.archivedAt);
      const override = normalizeAccountValuationOverride(
        overrideDocument?.exists
          ? overrideDocument.data() as Record<string, unknown>
          : null,
      );

      return applyAccountValuationOverride(assets, override).assets;
    },
    { attempts: 3, label: 'readAdminPortfolioAssets' },
  );
}

/** 投資月報 2.0 的向前改善：逐日保存流水狀態及報價時間。預設關閉，只增加欄位。 */
const isReportDataCaptureEnabled = () => process.env.REPORT_V2_DATA_CAPTURE === 'true';

/** 流水當日的匯率只取自當日的快照，並須確實在當日拍攝；不會以拍攝新快照時（即翌日）的匯率代替。 */
function ratesOfSnapshotDate(date: string, snapshot: Record<string, unknown> | undefined): Record<string, unknown> | null {
  const captured = snapshot?.capturedAt instanceof Timestamp ? snapshot.capturedAt.toMillis() : parseInstant(snapshot?.capturedAt);
  const rates = snapshot?.fxRatesUsed;
  return captured !== null && snapshot?.fxSource !== 'default' && hongKongDate(captured) === date && rates && typeof rates === 'object' ? rates as Record<string, unknown> : null;
}

/** 讀取失敗只標示為未能取得，不可影響快照本身。 */
export async function readFlowCapture(snapshotDate: string, db?: Firestore) {
  const date = shiftDate(snapshotDate, -1);
  try {
    const portfolio = (db ?? getFirebaseAdminDb()).collection(SHARED_PORTFOLIO_COLLECTION).doc(SHARED_PORTFOLIO_DOC_ID);
    const ledger = portfolio.collection('accountCashFlows');
    const [registered, effective, snapshotOfDate] = await Promise.all([
      ledger.where('date', '==', date).get(),
      // 登記在其他日期、但註明於當日生效的流水，同樣屬於當日。前後各多讀一日以涵蓋不同時區的寫法，歸日由 buildFlowCapture 判斷。
      ledger.where('effectiveAt', '>=', shiftDate(date, -1)).where('effectiveAt', '<=', shiftDate(date, 2)).get(),
      portfolio.collection('portfolioSnapshots').doc(`daily-${date}`).get(),
    ]);
    const records = new Map([...registered.docs, ...effective.docs].map((entry) => [entry.id, { ...entry.data(), id: entry.id }]));
    return buildFlowCapture(date, [...records.values()], ratesOfSnapshotDate(date, snapshotOfDate.data()));
  } catch (error) {
    console.warn('[portfolioSnapshot] 未能讀取上一日流水', { error: error instanceof Error ? error.name : 'unknown_error' });
    return buildFlowCapture(date, null, null);
  }
}

/** 上一次每日更新的匯率可沿用的時限：涵蓋一次更新失敗及救援時差，並容許短暫延誤。 */
const SNAPSHOT_FX_MAX_AGE_MS = 48 * 60 * 60 * 1000;

/**
 * P0-1: 新增 fxRates 參數，允許主流程傳入 pre-fetched 匯率，避免 snapshot 獨立再抓。
 * P0-2: 新增 fxRatesUsed / fxSource 欄位到 snapshot 文件，提升可追溯性。
 *
 * 匯率解析優先順序：
 *   1. params.fxRates（主流程傳入）— 'cron_pipeline'
 *   2. readPersistedFxRates()（Firestore 持久化值）— 'persisted'
 *   3. fetchLiveFxRates()（live fetch）— 'live'
 */
export async function captureAdminPortfolioSnapshot(params: {
  netExternalFlowHKD?: number;
  reason?: string;
  snapshotId: string;
  snapshotQuality?: 'strict' | 'fallback';
  coveragePct?: number;
  fallbackAssetCount?: number;
  missingAssetCount?: number;
  force?: boolean;
  fxRates?: FxRates;  // P0-1: pre-fetched rates from cron pipeline
  holdings?: Array<AdminPortfolioAsset & { id: string }>;
}) {
  const db = getFirebaseAdminDb();
  const snapshotId = params.snapshotId?.trim();

  validateDailySnapshotId(snapshotId);

  const snapshotRef = db
    .collection(SHARED_PORTFOLIO_COLLECTION)
    .doc(SHARED_PORTFOLIO_DOC_ID)
    .collection('portfolioSnapshots')
    .doc(snapshotId);

  if (!params.force) {
    const existingSnapshot = await snapshotRef.get();

    if (existingSnapshot.exists) {
      return {
        skipped: true as const,
        reason: 'already_exists' as const,
      };
    }
  }

  // P0-1: 匯率解析（三級 fallback）
  let fxSource: 'cron_pipeline' | 'persisted' | 'live' | 'default';
  let fxRates: FxRates;

  if (params.fxRates) {
    fxRates = params.fxRates;
    fxSource = 'cron_pipeline';
  } else {
    const persisted = await readPersistedFxRates(SNAPSHOT_FX_MAX_AGE_MS);
    if (persisted) {
      fxRates = persisted;
      fxSource = 'persisted';
    } else {
      const live = await withRetry(() => fetchLiveFxRatesWithStatus(), {
        attempts: 3,
        label: 'fetchLiveFxRates-snapshot',
      });
      fxRates = live.rates;
      // 內置固定匯率並非市場匯率，必須如實標示。
      fxSource = live.usingFallback ? 'default' : 'live';
    }
  }

  const holdings = params.holdings ?? await readAdminPortfolioAssets();

  const captureReportData = isReportDataCaptureEnabled();
  const snapshotDate = getHongKongDateKey();
  const holdingsPayload = holdings.map((holding) => ({
    assetId: holding.id,
    name: holding.name,
    symbol: holding.symbol,
    assetType: holding.assetType,
    accountSource: holding.accountSource,
    currency: holding.currency,
    quantity: holding.quantity,
    currentPrice: holding.currentPrice,
    priceAsOf: holding.lastPriceUpdatedAt ?? null,  // P2-6: 追溯價格時間
    averageCost: holding.averageCost,
    marketValueHKD: convertToHKDValue(
      holding.quantity * holding.currentPrice,
      holding.currency,
      fxRates as unknown as Record<string, number>,
    ),
    ...(captureReportData ? buildHoldingCaptureFields(holding) : {}),
  }));

  const totalValueHKD = holdingsPayload.reduce((sum, holding) => sum + holding.marketValueHKD, 0);

  await snapshotRef.set({
    capturedAt: FieldValue.serverTimestamp(),
    date: snapshotDate,
    totalValueHKD,
    netExternalFlowHKD: params.netExternalFlowHKD ?? 0,
    assetCount: holdings.length,
    holdings: holdingsPayload,
    reason: params.reason ?? 'daily_snapshot',
    snapshotQuality: params.snapshotQuality ?? 'strict',
    coveragePct: typeof params.coveragePct === 'number' ? params.coveragePct : 100,
    fallbackAssetCount: typeof params.fallbackAssetCount === 'number' ? params.fallbackAssetCount : 0,
    missingAssetCount: typeof params.missingAssetCount === 'number' ? params.missingAssetCount : 0,
    // P0-2: 記錄當次 snapshot 使用的匯率，提升可追溯性
    fxRatesUsed: {
      USD: fxRates.USD,
      JPY: fxRates.JPY,
      HKD: fxRates.HKD ?? 1,
    },
    fxSource,
    ...(captureReportData ? { externalFlowCapture: await readFlowCapture(snapshotDate) } : {}),
    updatedAt: FieldValue.serverTimestamp(),
  });

  return {
    assetCount: holdings.length,
    totalValueHKD,
  };
}
