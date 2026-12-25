import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { getFirebaseAdminDb } from "./firebaseAdmin.js";
import { fetchLiveFxRatesWithStatus } from "./updatePrices.js";
import { withRetry } from "./retry.js";
import { convertToHKDValue } from "../src/lib/currency.js";
import {
  applyAccountValuationOverride,
  normalizeAccountValuationOverride
} from "../src/lib/portfolio/accountValuationOverride.js";
import { buildFlowCapture, buildHoldingCaptureFields } from "../src/lib/reportV2/captureFields.js";
import { hongKongDate, parseInstant, shiftDate } from "../src/lib/reportV2/period.js";
const SHARED_PORTFOLIO_COLLECTION = "portfolio";
const SHARED_PORTFOLIO_DOC_ID = "app";
function normalizeAssetType(value) {
  if (value === "stock" || value === "etf" || value === "bond" || value === "crypto" || value === "cash") {
    return value;
  }
  return "stock";
}
function getHongKongDateKey(date = /* @__PURE__ */ new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Hong_Kong",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(date);
}
function validateDailySnapshotId(snapshotId) {
  if (!snapshotId) {
    throw new Error("snapshotId is required\uFF0C\u5FC5\u9808\u4F7F\u7528 daily-YYYY-MM-DD \u683C\u5F0F");
  }
  if (!/^daily-\d{4}-\d{2}-\d{2}$/.test(snapshotId)) {
    throw new Error("snapshotId is required\uFF0C\u5FC5\u9808\u4F7F\u7528 daily-YYYY-MM-DD \u683C\u5F0F");
  }
}
function normalizeAssetInput(value) {
  const lastPriceUpdatedAt = value.lastPriceUpdatedAt instanceof Timestamp ? value.lastPriceUpdatedAt.toDate().toISOString() : typeof value.lastPriceUpdatedAt === "string" ? value.lastPriceUpdatedAt : void 0;
  const priceAsOf = value.priceAsOf instanceof Timestamp ? value.priceAsOf.toDate().toISOString() : typeof value.priceAsOf === "string" ? value.priceAsOf : void 0;
  const archivedAt = value.archivedAt instanceof Timestamp ? value.archivedAt.toDate().toISOString() : typeof value.archivedAt === "string" ? value.archivedAt : void 0;
  return {
    name: typeof value.name === "string" ? value.name : "",
    symbol: typeof value.symbol === "string" ? value.symbol : "",
    assetType: normalizeAssetType(value.assetType),
    accountSource: value.accountSource === "Futu" || value.accountSource === "IB" || value.accountSource === "Crypto" || value.accountSource === "Other" ? value.accountSource : "Other",
    currency: typeof value.currency === "string" ? value.currency : "USD",
    quantity: typeof value.quantity === "number" ? value.quantity : 0,
    averageCost: typeof value.averageCost === "number" ? value.averageCost : 0,
    currentPrice: typeof value.currentPrice === "number" ? value.currentPrice : 0,
    managedCrypto: value.managedCrypto === true,
    managedManualPrice: value.managedManualPrice === true,
    managedCryptoLiability: value.managedCryptoLiability === true,
    priceAsOf,
    lastPriceUpdatedAt,
    archivedAt,
    ...typeof value.priceSourceName === "string" ? { priceSourceName: value.priceSourceName } : {},
    ...typeof value.priceSourceUrl === "string" ? { priceSourceUrl: value.priceSourceUrl } : {}
  };
}
async function readPersistedFxRates(maxAgeMs = 24 * 60 * 60 * 1e3) {
  try {
    const db = getFirebaseAdminDb();
    const docSnap = await db.collection(SHARED_PORTFOLIO_COLLECTION).doc(SHARED_PORTFOLIO_DOC_ID).get();
    const data = docSnap.data()?.fxRates;
    if (!data) return null;
    const updatedAtRaw = data.updatedAt;
    const updatedAt = typeof updatedAtRaw === "string" ? new Date(updatedAtRaw) : updatedAtRaw instanceof Timestamp ? updatedAtRaw.toDate() : null;
    if (!updatedAt || Number.isNaN(updatedAt.getTime()) || Date.now() - updatedAt.getTime() > maxAgeMs) {
      return null;
    }
    const USD = typeof data.USD === "number" && data.USD > 0 ? data.USD : null;
    const JPY = typeof data.JPY === "number" && data.JPY > 0 ? data.JPY : null;
    const HKD = typeof data.HKD === "number" && data.HKD > 0 ? data.HKD : 1;
    if (!USD || !JPY) return null;
    return { USD, JPY, HKD };
  } catch {
    return null;
  }
}
async function readAdminPortfolioAssets(options = {}) {
  return withRetry(
    async () => {
      const db = getFirebaseAdminDb();
      const portfolioRef = db.collection(SHARED_PORTFOLIO_COLLECTION).doc(SHARED_PORTFOLIO_DOC_ID);
      const [snapshot, overrideDocument] = await Promise.all([
        portfolioRef.collection("assets").get(),
        options.applyAccountValuationOverrides ? portfolioRef.collection("accountValuationOverrides").doc("Crypto").get() : Promise.resolve(null)
      ]);
      const assets = snapshot.docs.map((document) => ({
        id: document.id,
        ...normalizeAssetInput(document.data())
      })).filter((asset) => !asset.archivedAt);
      const override = normalizeAccountValuationOverride(
        overrideDocument?.exists ? overrideDocument.data() : null
      );
      return applyAccountValuationOverride(assets, override).assets;
    },
    { attempts: 3, label: "readAdminPortfolioAssets" }
  );
}
const isReportDataCaptureEnabled = () => process.env.REPORT_V2_DATA_CAPTURE === "true";
function ratesOfSnapshotDate(date, snapshot) {
  const captured = snapshot?.capturedAt instanceof Timestamp ? snapshot.capturedAt.toMillis() : parseInstant(snapshot?.capturedAt);
  const rates = snapshot?.fxRatesUsed;
  return captured !== null && snapshot?.fxSource !== "default" && hongKongDate(captured) === date && rates && typeof rates === "object" ? rates : null;
}
async function readFlowCapture(snapshotDate, db) {
  const date = shiftDate(snapshotDate, -1);
  try {
    const portfolio = (db ?? getFirebaseAdminDb()).collection(SHARED_PORTFOLIO_COLLECTION).doc(SHARED_PORTFOLIO_DOC_ID);
    const ledger = portfolio.collection("accountCashFlows");
    const [registered, effective, snapshotOfDate] = await Promise.all([
      ledger.where("date", "==", date).get(),
      // 登記在其他日期、但註明於當日生效的流水，同樣屬於當日。前後各多讀一日以涵蓋不同時區的寫法，歸日由 buildFlowCapture 判斷。
      ledger.where("effectiveAt", ">=", shiftDate(date, -1)).where("effectiveAt", "<=", shiftDate(date, 2)).get(),
      portfolio.collection("portfolioSnapshots").doc(`daily-${date}`).get()
    ]);
    const records = new Map([...registered.docs, ...effective.docs].map((entry) => [entry.id, { ...entry.data(), id: entry.id }]));
    return buildFlowCapture(date, [...records.values()], ratesOfSnapshotDate(date, snapshotOfDate.data()));
  } catch (error) {
    console.warn("[portfolioSnapshot] \u672A\u80FD\u8B80\u53D6\u4E0A\u4E00\u65E5\u6D41\u6C34", { error: error instanceof Error ? error.name : "unknown_error" });
    return buildFlowCapture(date, null, null);
  }
}
const SNAPSHOT_FX_MAX_AGE_MS = 48 * 60 * 60 * 1e3;
async function captureAdminPortfolioSnapshot(params) {
  const db = getFirebaseAdminDb();
  const snapshotId = params.snapshotId?.trim();
  validateDailySnapshotId(snapshotId);
  const snapshotRef = db.collection(SHARED_PORTFOLIO_COLLECTION).doc(SHARED_PORTFOLIO_DOC_ID).collection("portfolioSnapshots").doc(snapshotId);
  if (!params.force) {
    const existingSnapshot = await snapshotRef.get();
    if (existingSnapshot.exists) {
      return {
        skipped: true,
        reason: "already_exists"
      };
    }
  }
  let fxSource;
  let fxRates;
  if (params.fxRates) {
    fxRates = params.fxRates;
    fxSource = "cron_pipeline";
  } else {
    const persisted = await readPersistedFxRates(SNAPSHOT_FX_MAX_AGE_MS);
    if (persisted) {
      fxRates = persisted;
      fxSource = "persisted";
    } else {
      const live = await withRetry(() => fetchLiveFxRatesWithStatus(), {
        attempts: 3,
        label: "fetchLiveFxRates-snapshot"
      });
      fxRates = live.rates;
      fxSource = live.usingFallback ? "default" : "live";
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
    priceAsOf: holding.lastPriceUpdatedAt ?? null,
    // P2-6: 追溯價格時間
    averageCost: holding.averageCost,
    marketValueHKD: convertToHKDValue(
      holding.quantity * holding.currentPrice,
      holding.currency,
      fxRates
    ),
    ...captureReportData ? buildHoldingCaptureFields(holding) : {}
  }));
  const totalValueHKD = holdingsPayload.reduce((sum, holding) => sum + holding.marketValueHKD, 0);
  await snapshotRef.set({
    capturedAt: FieldValue.serverTimestamp(),
    date: snapshotDate,
    totalValueHKD,
    netExternalFlowHKD: params.netExternalFlowHKD ?? 0,
    assetCount: holdings.length,
    holdings: holdingsPayload,
    reason: params.reason ?? "daily_snapshot",
    snapshotQuality: params.snapshotQuality ?? "strict",
    coveragePct: typeof params.coveragePct === "number" ? params.coveragePct : 100,
    fallbackAssetCount: typeof params.fallbackAssetCount === "number" ? params.fallbackAssetCount : 0,
    missingAssetCount: typeof params.missingAssetCount === "number" ? params.missingAssetCount : 0,
    // P0-2: 記錄當次 snapshot 使用的匯率，提升可追溯性
    fxRatesUsed: {
      USD: fxRates.USD,
      JPY: fxRates.JPY,
      HKD: fxRates.HKD ?? 1
    },
    fxSource,
    ...captureReportData ? { externalFlowCapture: await readFlowCapture(snapshotDate) } : {},
    updatedAt: FieldValue.serverTimestamp()
  });
  return {
    assetCount: holdings.length,
    totalValueHKD
  };
}
export {
  captureAdminPortfolioSnapshot,
  readAdminPortfolioAssets,
  readFlowCapture,
  readPersistedFxRates
};
