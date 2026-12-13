// Type definitions for @leash/agent (Stellar testnet only).
export declare const TESTNET_PASSPHRASE: string;
export declare const DEFAULT_RPC_URL: string;
export declare const USDC_DECIMALS: 7;
export declare const CONTRACT_ERROR_NAMES: Record<number, string>;

export interface ContractError { code: number; name: string }
export declare function parseContractError(text: unknown): ContractError | null;

export declare function parseAmountToStroops(raw: string | number, label?: string): bigint;
export declare function formatStroops(stroops: bigint | number | string): string;
export declare function assertAddress(value: string, label?: string): string;

export interface Deployment {
  network: "stellar:testnet";
  version: number | null;
  vaultId: string;
  owner: string | null;
  token: string | null;
  merchant: string | null;
  agents: Record<string, string>;
  source: string;
}
export declare function normalizeDeployment(raw: unknown, source?: string): Deployment;
export declare function loadDeploymentConfig(options?: {
  path?: string; root?: string; env?: Record<string, string | undefined>;
}): Deployment;

export interface PolicyView {
  per_tx_cap: string; daily_cap: string; spent_today: string;
  day_bucket: number; expiry: number; revoked: boolean; allowlist: string[];
  perTxCapStroops: string; dailyCapStroops: string;
  perTxCapUsdc: string; dailyCapUsdc: string;
  spentTodayStroops: string; spentTodayUsdc: string;
  remainingTodayStroops: string; remainingTodayUsdc: string;
  dailyUsedPct: number;
  status: "active" | "revoked" | "expired";
  [key: string]: unknown;
}
export declare function policyView(policy: unknown, nowMs?: number): PolicyView | null;

export interface ValidatedPolicy {
  agent: string; perTxCapStroops: bigint; dailyCapStroops: bigint;
  expirySecs: number; allowlist: string[];
}
export declare function validatePolicyInput(input: {
  agent: string; perTxCap: string; dailyCap: string;
  expiryDays?: number; allowlist: string[] | string;
}): ValidatedPolicy;

export declare function csvEscape(value: unknown): string;
export declare const PAYMENT_CSV_COLUMNS: string[];

export interface Payment {
  txHash: string; ledger: number; closedAt: string;
  agent: string | null; merchant: string | null;
  amountStroops: string; amountUsdc: string; explorer: string;
  [key: string]: unknown;
}
export declare function paymentsToCsv(
  payments: Payment[],
  columns?: { key: string; header: string }[] | null,
): string;

export interface VaultState {
  network: string; vault: string; owner: string;
  balanceStroops: string; balanceUsdc: string;
  agents: { address: string; policy: PolicyView | null }[];
  agentCount: number; latestLedger: number; readAt: string;
  payments?: Payment[];
  [key: string]: unknown;
}

export interface BuiltTx {
  method: string; vaultId: string; sourceAddress: string;
  xdr: string; summary: string;
}

export interface LeashClientOptions {
  vaultId?: string; deployment?: Deployment; sourceAddress?: string;
  rpcUrl?: string; stateUrl?: string;
  fetchImpl?: typeof fetch; rpcImpl?: unknown; stellarSdk?: unknown;
}

export declare class LeashClient {
  constructor(options: LeashClientOptions);
  readonly vaultId: string;
  readonly sourceAddress: string | null;
  getState(): Promise<VaultState>;
  getPolicy(agent: string): Promise<PolicyView | null>;
  getPayments(limit?: number): Promise<Payment[]>;
  getPaymentsCsv(limit?: number): Promise<string>;
  buildPayTx(input: { agent: string; merchant: string; amountUsdc?: string; amountStroops?: bigint | string }): Promise<BuiltTx>;
  buildSetPolicyTx(input: { owner: string; agent: string; perTxCap: string; dailyCap: string; expiryDays?: number; allowlist: string[] | string }): Promise<BuiltTx>;
  buildRevokeTx(input: { owner: string; agent: string }): Promise<BuiltTx>;
  buildDepositTx(input: { from: string; amountUsdc: string }): Promise<BuiltTx>;
  buildWithdrawTx(input: { owner: string; to: string; amountUsdc: string }): Promise<BuiltTx>;
  // vault v4 (phase 8)
  getV4State(): Promise<Record<string, unknown>>;
  buildV4Tx(method: string, input: { source: string; args: { type: string; value: unknown }[] }): Promise<BuiltTx>;
  buildSetFreezeConfigTx(input: { owner: string; agent: string; maxCount: number; windowSecs: number; freezeSecs: number }): Promise<BuiltTx>;
  buildSetUsdCapsTx(input: { owner: string; agent: string; perTxUsd: string; dailyUsd: string }): Promise<BuiltTx>;
  buildCreateSubscriptionTx(input: { owner: string; agent: string; merchant: string; amountUsdc: string; intervalSecs: number; expiryDays?: number }): Promise<BuiltTx>;
  buildEscrowHoldTx(input: { agent: string; merchant: string; amountUsdc: string; releaseAfterSecs?: number; expiryDays?: number }): Promise<BuiltTx>;
  submitWithSigner(
    built: BuiltTx,
    sign: (xdr: string) => Promise<string>,
    options?: { pollMs?: number; maxPolls?: number },
  ): Promise<{ hash: string; status: string }>;
}

export declare function clientFromConfig(options?: {
  path?: string; root?: string; client?: LeashClientOptions;
}): LeashClient;
