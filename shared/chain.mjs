// Shared read-only Stellar testnet helpers (no secrets in here).
import * as StellarSdk from "@stellar/stellar-sdk";

export const NETWORK_PASSPHRASE = StellarSdk.Networks.TESTNET;
export const RPC_URL = process.env.SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org";
export const USDC_CONTRACT =
  "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
export const USDC_DECIMALS = 7;
// Demo vault v4 (deployment.json / deployment-v4.json): v3 rules +
// auto-freeze, USD oracle caps, multisig, dead-man, subscriptions,
// escrow, budget links.
export const DEMO_VAULT = "CAJCXQB7T7GEUB7FHG36JEVVQJAJJSVD3U7OMFL6QQJ4MTT2TA5WLGII";
export const VAULT_WASM_HASH =
  "d54e7b0817f646006e5e2945bb8356aedf5786baed48ffb2dffb3d9bfddad10f";
// Second-asset vault: same contract family, still v2 wasm — label it.
export const EURC_VAULT = "CCAABMKS2JNKRESVGUGJC4FKQVZ3Q45MUHYVMCF33QMUHR2ZE74AF6FD";
export const EURC_CONTRACT = "CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ";
export const rpc = new StellarSdk.rpc.Server(RPC_URL);

export const addrScVal = (address) => StellarSdk.Address.fromString(address).toScVal();
export const i128ScVal = (n) => StellarSdk.nativeToScVal(BigInt(n), { type: "i128" });
export const fmtUsdc = (stroops) =>
  (Number(BigInt(stroops)) / 10 ** USDC_DECIMALS)
    .toFixed(7)
    .replace(/0+$/, "")
    .replace(/\.$/, ".0");

/** Simulate a read-only contract call; returns the native return value. */
export async function simulateRead(contractId, method, args, sourceAddress) {
  const account = await rpc.getAccount(sourceAddress);
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: "1000000",
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(new StellarSdk.Contract(contractId).call(method, ...args))
    .setTimeout(60)
    .build();
  const sim = await rpc.simulateTransaction(tx);
  if (sim.error) throw new Error(`simulate ${method}: ${sim.error}`);
  return StellarSdk.scValToNative(sim.result.retval);
}

const jsonSafe = (v) =>
  JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));

/** Policy as JSON-safe object plus display helpers. `spent_today` in
 *  the raw policy belongs to `day_bucket`; if the UTC day has rolled
 *  since the agent last paid, the effective spent today is 0 (the
 *  contract resets the counter on the agent's next payment). */
export function policyView(policy) {
  if (!policy) return null;
  const p = jsonSafe(policy);
  const todayBucket = Math.floor(Date.now() / 1000 / 86_400);
  const spentEffective =
    Number(p.day_bucket) === todayBucket ? BigInt(p.spent_today) : 0n;
  return {
    ...p,
    perTxCapUsdc: fmtUsdc(p.per_tx_cap),
    dailyCapUsdc: fmtUsdc(p.daily_cap),
    spentTodayStroops: spentEffective.toString(),
    spentTodayUsdc: fmtUsdc(spentEffective),
    // v3 fields (absent on v2 policies -> safe defaults)
    approvalThresholdStroops: String(p.approval_threshold ?? "0"),
    approvalThresholdUsdc: fmtUsdc(p.approval_threshold ?? 0),
    hoursEnabled: Boolean(p.hours_enabled),
    startHour: Number(p.start_hour ?? 0),
    endHour: Number(p.end_hour ?? 0),
    categoryCaps: (p.category_caps ?? []).map((c) => ({
      category: c.category,
      dailyCapStroops: String(c.daily_cap),
      dailyCapUsdc: fmtUsdc(c.daily_cap),
    })),
    status: p.revoked
      ? "revoked"
      : Number(p.expiry) * 1000 <= Date.now()
        ? "expired"
        : "active",
  };
}

/** Normalize a PendingPayment enum status from scValToNative. */
export function pendingStatusName(status) {
  if (typeof status === "string") return status;
  if (Array.isArray(status)) return String(status[0] ?? "Pending");
  if (status && typeof status === "object") return Object.keys(status)[0] ?? "Pending";
  return "Pending";
}

export function pendingView(pending) {
  const p = jsonSafe(pending);
  return {
    id: String(p.id),
    agent: p.agent,
    merchant: p.merchant,
    amountStroops: String(p.amount),
    amountUsdc: fmtUsdc(p.amount),
    createdAt: Number(p.created_at),
    expiresAt: Number(p.expires_at),
    status: pendingStatusName(p.status),
  };
}

/** Owner approval inbox (v3 get_pending_payments). Best-effort: a v2
 *  vault has no such method, so callers get [] plus the error note
 *  instead of a broken state response. */
export async function getPendingApprovals(vaultId, sourceAddress) {
  try {
    const pending = await simulateRead(vaultId, "get_pending_payments", [], sourceAddress);
    return { pendingApprovals: (pending ?? []).map(pendingView) };
  } catch (err) {
    return { pendingApprovals: [], pendingApprovalsError: String(err?.message ?? err).slice(0, 200) };
  }
}

/** Merchant -> category map for every merchant on some allowlist
 *  (v3 get_merchant_category). Best-effort per merchant. */
export async function getMerchantCategories(vaultId, agents, sourceAddress) {
  const merchants = [...new Set(agents.flatMap((a) => a.policy?.allowlist ?? []))];
  const entries = await Promise.all(merchants.map(async (merchant) => {
    try {
      const category = await simulateRead(
        vaultId, "get_merchant_category", [addrScVal(merchant)], sourceAddress);
      return [merchant, category ?? null];
    } catch {
      return [merchant, null];
    }
  }));
  return Object.fromEntries(entries);
}

export async function getV4State(vaultId, agents, sourceAddress) {
  const read = async (m, args = []) => {
    try { return jsonSafe(await simulateRead(vaultId, m, args, sourceAddress)); }
    catch { return null; }
  };
  const [subscriptions, escrows, budgetLinks, deadman, multisig, oracle, reserved] =
    await Promise.all(["get_subscriptions","get_escrows","get_budget_links","get_deadman",
      "get_multisig","get_oracle","escrow_reserved"].map((m) => read(m)));
  const freeze = {};
  await Promise.all(agents.map(async (a) => {
    const arg = [addrScVal(a.address)];
    const [cfg, st, usd] = await Promise.all([
      read("get_freeze_config", arg), read("get_freeze_state", arg), read("get_usd_caps", arg)]);
    freeze[a.address] = { config: cfg, state: st, usdCaps: usd };
  }));
  const strip = (rows) => (rows ?? []).map((r) => {
    const { code_hash, ...rest } = r ?? {};
    return { ...rest, amountUsdc: r?.amount != null ? fmtUsdc(r.amount) : undefined };
  });
  return { subscriptions: strip(subscriptions), escrows: strip(escrows),
    budgetLinks: strip(budgetLinks), deadman, multisig, oracle, freeze,
    escrowReservedStroops: String(reserved ?? "0") };
}

/** Live multi-agent vault state for dashboards. All values on-chain:
 *  balance, owner, and every registered agent with its own policy
 *  (one get_all_policies call). */
export async function getVaultState(vaultId, sourceAddress, opts = {}) {
  const [balance, allPolicies, owner, latest] = await Promise.all([
    simulateRead(vaultId, "balance", [], sourceAddress),
    simulateRead(vaultId, "get_all_policies", [], sourceAddress),
    simulateRead(vaultId, "owner", [], sourceAddress),
    rpc.getLatestLedger(),
  ]);
  const agents = (allPolicies ?? []).map(([address, policy]) => ({
    address,
    policy: policyView(policy),
  }));
  const [{ pendingApprovals, pendingApprovalsError }, merchantCategories, v4] =
    await Promise.all([
      getPendingApprovals(vaultId, sourceAddress),
      getMerchantCategories(vaultId, agents, sourceAddress),
      getV4State(vaultId, agents, sourceAddress),
    ]);
  return {
    network: "stellar:testnet",
    vault: vaultId,
    vaultVersion: opts.version ?? (vaultId === DEMO_VAULT ? 4 : null),
    wasmHash: vaultId === DEMO_VAULT ? VAULT_WASM_HASH : null,
    pendingApprovals,
    ...(pendingApprovalsError ? { pendingApprovalsError } : {}),
    merchantCategories,
    ...v4,
    owner,
    token: USDC_CONTRACT,
    balanceStroops: balance.toString(),
    balanceUsdc: fmtUsdc(balance),
    agents,
    agentCount: agents.length,
    latestLedger: latest.sequence,
    readAt: new Date().toISOString(),
  };
}

/** One agent's live policy summary (merchant /leash/policy endpoint). */
export async function getAgentPolicy(vaultId, agentAddress, sourceAddress) {
  const [balance, policy, owner, latest] = await Promise.all([
    simulateRead(vaultId, "balance", [], sourceAddress),
    simulateRead(vaultId, "get_policy", [addrScVal(agentAddress)], sourceAddress),
    simulateRead(vaultId, "owner", [], sourceAddress),
    rpc.getLatestLedger(),
  ]);
  return {
    network: "stellar:testnet",
    vault: vaultId,
    owner,
    token: USDC_CONTRACT,
    balanceStroops: balance.toString(),
    balanceUsdc: fmtUsdc(balance),
    agent: agentAddress,
    policy: policyView(policy),
    latestLedger: latest.sequence,
    readAt: new Date().toISOString(),
  };
}

/** Recent vault `pay` events, newest first, with explorer links.
 *  Each event identifies the paying agent (topic 2).
 *  The RPC scans a bounded ledger window per getEvents call, so page
 *  forward with the cursor from ~9k ledgers back (~12h) — enough for
 *  a live activity feed; older history lives on the explorer. */
export async function getRecentPayEvents(vaultId, limit = 10) {
  const latest = await rpc.getLatestLedger();
  const payTopic = StellarSdk.xdr.ScVal.scvSymbol("pay").toXDR("base64");
  const filters = [
    // topic patterns need one segment per topic, "*" = wildcard
    { type: "contract", contractIds: [vaultId], topics: [[payTopic, "*", "*"]] },
  ];
  const found = [];
  let cursor;
  for (let page = 0; page < 20; page++) {
    const res = await rpc.getEvents(
      cursor
        ? { cursor, filters, limit: 100 }
        : { startLedger: Math.max(1, latest.sequence - 9_000), filters, limit: 100 },
    );
    found.push(...(res.events ?? []));
    if (!res.cursor || res.cursor === cursor) break;
    cursor = res.cursor;
    const lastLedger = res.events?.at(-1)?.ledger ?? 0;
    if (lastLedger >= latest.sequence) break;
  }
  return found
    .map((ev) => {
      const topics = ev.topic.map((t) => StellarSdk.scValToNative(t));
      const amount = StellarSdk.scValToNative(ev.value);
      return {
        txHash: ev.txHash,
        ledger: ev.ledger,
        closedAt: ev.ledgerClosedAt,
        agent: topics[1] ?? null,
        merchant: topics[2] ?? null,
        amountStroops: amount.toString(),
        amountUsdc: fmtUsdc(amount),
        explorer: `https://stellar.expert/explorer/testnet/tx/${ev.txHash}`,
      };
    })
    .sort((a, b) => b.ledger - a.ledger)
    .slice(0, limit);
}
