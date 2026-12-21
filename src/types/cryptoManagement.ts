export interface CryptoCoin {
  symbol: string;
  name: string;
  priceSource: 'coingecko' | 'manual';
  priceSourceId: string;
  manualPriceUsd: number | null;
  manualPriceAt: string | null;
}
export type CryptoAssetStatus = '可用' | '鎖定(質押)' | '鎖定(抵押)' | '質押所賺';
export interface CryptoPosition {
  id: string;
  symbol: string;
  custodian: string;
  quantity: number;
  status: string;
  network: string;
  collateralSymbol: string;
  stakingPositionId?: string;
  /** State version of the latest manual quantity change; earlier records no longer affect this balance. */
  adjustedVersion?: number;
}
export interface CryptoFunding {
  id: string;
  date: string;
  source: string;
  type: 'deposit' | 'withdrawal' | 'adjustment';
  hkd: number;
  usd: number;
  positionId?: string;
  quantity?: number;
  destination?: { custodian: string; symbol: string; network: string };
}
export interface CryptoManagementState {
  version: number;
  migratedAt: string;
  sourceChecksum: string;
  platforms?: string[];
  coins: CryptoCoin[];
  positions: CryptoPosition[];
  liabilities: CryptoPosition[];
  funding: CryptoFunding[];
}
export interface CryptoValuation {
  quantities: Record<string, number>;
  prices: Record<string, number | null>;
  warnings: string[];
  grossUsd: number;
  debtUsd: number;
  netUsd: number;
  principalHkd: number;
  withdrawnUsd: number;
}
export interface CryptoAssetSyncStatus {
  status: 'synced' | 'pending';
  version: number;
  checkedAt: string;
  coinCount: number;
  checksum: string;
  differences: Array<{ symbol: string; expectedQuantity: number; assetQuantity: number | null; reason: string }>;
  conflicts: string[];
}
export interface CryptoManagementResponse {
  assetsSync?: CryptoAssetSyncStatus | null;
  displayFx?: { usdHkd: number | null; updatedAt: string };
  draft?: { month: string; warnings: string[]; updatedAt: string } | null;
  state: CryptoManagementState | null;
  valuation: CryptoValuation | null;
  audit: Array<{ id: string; action: string; reason: string; at: string; version: number }>;
  sourceArchive: Array<{ id: string; title: string; rows: number }>;
}

export type CryptoMovementType = 'buy' | 'sell' | 'transfer' | 'transfer_in' | 'transfer_out' | 'stake' | 'unstake' | 'staking_reward' | 'staking_reward_release' | 'collateral_lock' | 'collateral_unlock';
export interface CryptoMovementInput {
  type: CryptoMovementType;
  date: string;
  symbol: string;
  quantity: number;
  sourcePositionId?: string;
  stakingPositionId?: string;
  destinationPositionId?: string;
  destination?: { custodian: string; status: CryptoAssetStatus; network: string };
  counterparty?: string;
  unitPrice?: number;
  fees?: number;
  quoteCurrency?: string;
  settlementPositionId?: string;
  note: string;
}
export interface CryptoMovementLeg {
  positionId: string;
  symbol: string;
  custodian: string;
  status: string;
  network: string;
  delta: number;
  before: number;
  after: number;
}
/** `adjustment` sets a balance by hand; it is never accepted as a trade or transfer. */
export type CryptoEntryType = CryptoMovementType | 'adjustment';
export interface CryptoMovementRevision {
  at: string;
  version: number;
  reason: string;
  changes: CryptoMovementLeg[];
  previous: Omit<CryptoMovementEntry, 'id' | 'createdAt' | 'version' | 'revisions'>;
}
export interface CryptoMovementEntry extends Omit<CryptoMovementInput, 'type'> {
  type: CryptoEntryType;
  revisions?: CryptoMovementRevision[];
  fundingId?: string;
  id: string;
  createdAt: string;
  version: number;
  legs: CryptoMovementLeg[];
  totalAmount: number | null;
  sourceLabel: string;
  destinationLabel: string;
  sourceCustodian: string;
  destinationCustodian: string;
}
export interface CryptoMovementHistory {
  entries: CryptoMovementEntry[];
  nextCursor: { createdAt: string; id: string } | null;
  opening: { at: string; version: number; positions: CryptoPosition[] } | null;
}
