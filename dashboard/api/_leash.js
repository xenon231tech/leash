// Leash public API shared core — read-only Stellar testnet queries
// (Soroban RPC simulate + getEvents). No secrets: owner actions sign
// in-browser via Varial. Used by api/state.js, api/policy.js,
// api/payments.js, api/reputation.js and api/docs.js. The leading
// underscore keeps Vercel from routing this file as an endpoint.
//
// ═══ VAULT SWAP POINT (phase 9) ═══
// When vault v5 is deployed, swap the three defaults below (or set
// VAULT_CONTRACT_ID / VAULT_VERSION / VAULT_WASM_HASH env vars) to the
// v5 values from deployment-v5.json. That is the only server-side
// change needed: every v5 read below is defensive (try/catch per
// call), so this code serves the current v4 vault today and lights up
// v5 fields automatically once the id points at a v5 vault. The
// browser reads the vault id/version from /api/state, so the UI
// follows with no edit. (dashboard/owner-core.js has its own
// DEMO_VAULT / VAULT_WASM_HASH defaults for create-vault; swap those
// two constants in the same commit.)
import * as StellarSdk from "@stellar/stellar-sdk";

export const NETWORK_PASSPHRASE = StellarSdk.Networks.TESTNET;
export const RPC_URL = process.env.SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org";
export const USDC_CONTRACT = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
export const USDC_DECIMALS = 7;
export const VAULT =
  process.env.VAULT_CONTRACT_ID ??
  "CAJCXQB7T7GEUB7FHG36JEVVQJAJJSVD3U7OMFL6QQJ4MTT2TA5WLGII"; // vault v5 (deployment-v5.json)
export const VAULT_VERSION = Number(process.env.VAULT_VERSION ?? 5); // vault v5
export const VAULT_WASM_HASH =
  process.env.VAULT_WASM_HASH ??
  "4e2d20ed7b5e73b13b5f317561091a6fff38707c07e3328bb6aef6f2c8b424e6"; // vault v5 wasm
export const OWNER =
  process.env.OWNER_ADDRESS ??
  "GDOEW2OAKV7O5ROZJ3AOCA3W7XJJ3FKBI2BXI57L2UCLHJEKHDAKNEKV";
export const EURC_CONTRACT = "CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ";
export const EURC_VAULT =
  process.env.EURC_VAULT_CONTRACT_ID ??
  "CCAABMKS2JNKRESVGUGJC4FKQVZ3Q45MUHYVMCF33QMUHR2ZE74AF6FD";

// Honest window limits, repeated in every public response.
export const WINDOW = {
  paymentsMax: 50,
  ledgerLookback: 9000,
  note: "Payments come from a recent ledger window (~9,000 ledgers, roughly 12 hours, max 50 rows). This is not full history; older payments live on the explorer.",
};

const rpc = new StellarSdk.rpc.Server(RPC_URL);
export const fmtUsdc = (stroops) =>
  (Number(BigInt(stroops)) / 10 ** USDC_DECIMALS)
    .toFixed(7)
    .replace(/0+$/, "")
    .replace(/\.$/, ".0");
const jsonSafe = (v) =>
  JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));

const accountCache = new Map();
export async function simulateRead(contractId, method, args, sourceAddress) {
  // Simulation does not consume sequence numbers; cache the account
  // object so a state read is ~15 RPC calls, not ~30.
  if (!accountCache.has(sourceAddress))
    accountCache.set(sourceAddress, await rpc.getAccount(sourceAddress));
  const account = accountCache.get(sourceAddress);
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

/** Defensive read: null when the method does not exist (older vault)
 *  or the read fails. Never breaks the state response. */
async function readOrNull(method, args = [], contractId = VAULT) {
  try { return jsonSafe(await simulateRead(contractId, method, args, OWNER)); }
  catch { return null; }
}
/** Try the primary getter name, then aliases (v5 naming may differ). */
async function readAny(names, args = []) {
  for (const name of names) {
    const v = await readOrNull(name, args);
    if (v != null) return v;
  }
  return null;
}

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

function statusName(status, fallback = "Pending") {
  if (typeof status === "string") return status;
  if (Array.isArray(status)) return String(status[0] ?? fallback);
  if (status && typeof status === "object") return Object.keys(status)[0] ?? fallback;
  return fallback;
}

async function getPendingApprovals() {
  try {
    const pending = await simulateRead(VAULT, "get_pending_payments", [], OWNER);
    return {
      pendingApprovals: (pending ?? []).map((raw) => {
        const p = jsonSafe(raw);
        return {
          id: String(p.id), agent: p.agent, merchant: p.merchant,
          amountStroops: String(p.amount), amountUsdc: fmtUsdc(p.amount),
          createdAt: Number(p.created_at), expiresAt: Number(p.expires_at),
          status: statusName(p.status),
        };
      }),
    };
  } catch (err) {
    return { pendingApprovals: [],
      pendingApprovalsError: String(err?.message ?? err).slice(0, 200) };
  }
}

const knownMerchants = (agents, payments = []) => [...new Set([
  ...agents.flatMap((a) => a.policy?.allowlist ?? []),
  ...payments.map((p) => p.merchant).filter(Boolean),
])];

async function getMerchantCategories(agents) {
  const entries = await Promise.all(knownMerchants(agents).map(async (merchant) => {
    try {
      const category = await simulateRead(VAULT, "get_merchant_category",
        [StellarSdk.Address.fromString(merchant).toScVal()], OWNER);
      return [merchant, category ?? null];
    } catch { return [merchant, null]; }
  }));
  return Object.fromEntries(entries);
}

async function getV4State(agents) {
  const [subscriptions, escrows, budgetLinks, deadman, multisig, oracle, escrowReserved] =
    await Promise.all([
      readOrNull("get_subscriptions"), readOrNull("get_escrows"),
      readOrNull("get_budget_links"), readOrNull("get_deadman"),
      readOrNull("get_multisig"), readOrNull("get_oracle"),
      readOrNull("escrow_reserved"),
    ]);
  const freeze = {};
  await Promise.all(agents.map(async (a) => {
    const arg = [StellarSdk.Address.fromString(a.address).toScVal()];
    const [cfg, st, usd] = await Promise.all([
      readOrNull("get_freeze_config", arg), readOrNull("get_freeze_state", arg),
      readOrNull("get_usd_caps", arg)]);
    freeze[a.address] = { config: cfg, state: st, usdCaps: usd };
  }));
  const strip = (rows) => (rows ?? []).map((r) => {
    const { code_hash, ...rest } = r ?? {};
    return { ...rest, amountUsdc: r?.amount != null ? fmtUsdc(r.amount) : undefined };
  });
  return {
    subscriptions: strip(subscriptions), escrows: strip(escrows),
    budgetLinks: strip(budgetLinks), deadman, multisig, oracle, freeze,
    escrowReservedStroops: String(escrowReserved ?? "0"),
  };
}

/** Vault v5 fields (phase 9), every read defensive: on a v4 vault all
 *  of these come back null/empty and `v5Available` is false, so the
 *  dashboard can label v5 panels honestly instead of faking data. */
async function getV5State(agents, payments) {
  const addr = (a) => [StellarSdk.Address.fromString(a).toScVal()];
  // Fast path on a pre-v5 vault: one probe read instead of ~15 doomed
  // simulations. When VAULT_VERSION says v5, always do the full read.
  if (VAULT_VERSION < 5) {
    const probe = await readAny(["get_min_reputation", "min_reputation"]);
    if (probe == null)
      return { v5Available: false, topupConfig: null, minReputation: null,
        merchantReputation: Object.fromEntries(
          knownMerchants(agents, payments).map((m) => [m, null])),
        policyVersions: {}, roles: {}, teamRoles: null, refundRequests: [] };
  }
  const [topupConfig, minReputation, refundRequests, teamRoles] = await Promise.all([
    readAny(["get_topup", "get_topup_config", "get_top_up_config"]),
    readAny(["get_min_reputation", "min_reputation"]),
    readAny(["get_pending_refunds", "get_refund_requests", "get_refunds"]),
    readAny(["list_team", "get_roles", "get_team_roles"]),
  ]);
  const merchants = knownMerchants(agents, payments);
  const merchantReputation = {};
  await Promise.all(merchants.map(async (merchant) => {
    merchantReputation[merchant] =
      await readAny(["get_merchant_reputation", "get_reputation"], addr(merchant));
  }));
  const policyVersions = {};
  const roles = {};
  await Promise.all(agents.map(async (a) => {
    policyVersions[a.address] =
      await readAny(["get_policy_versions", "get_policy_history"], addr(a.address));
  }));
  await Promise.all([OWNER, ...agents.map((a) => a.address)].map(async (who) => {
    roles[who] = await readAny(["get_role"], addr(who));
  }));
  const refunds = (refundRequests ?? []).map((raw) => {
    const r = jsonSafe(raw) ?? {};
    delete r.ref_hash; // opaque bytes; not useful in JSON
    return {
      ...r,
      id: r.id != null ? String(r.id) : null,
      amountStroops: r.amount != null ? String(r.amount) : null,
      amountUsdc: r.amount != null ? fmtUsdc(r.amount) : null,
      status: statusName(r.status),
    };
  });
  const v5Available = Boolean(
    topupConfig != null || minReputation != null || refundRequests != null ||
    teamRoles != null ||
    Object.values(merchantReputation).some((v) => v != null) ||
    Object.values(policyVersions).some((v) => v != null) ||
    Object.values(roles).some((v) => v != null));
  return {
    v5Available,
    topupConfig,
    minReputation: minReputation == null ? null : Number(minReputation),
    merchantReputation,
    policyVersions,
    roles,
    teamRoles,
    refundRequests: refunds,
  };
}

export async function getRecentPayEvents(limit = 50) {
  const latest = await rpc.getLatestLedger();
  const topic = (name) => StellarSdk.xdr.ScVal.scvSymbol(name).toXDR("base64");
  // "pay" = agent -> merchant; "agent_pay" = agent -> agent (v5).
  // A filter whose topic count does not match simply returns nothing.
  const filters = [
    { type: "contract", contractIds: [VAULT], topics: [[topic("pay"), "*", "*"]] },
    { type: "contract", contractIds: [VAULT], topics: [[topic("agent_pay"), "*", "*"]] },
  ];
  const found = [];
  let cursor;
  for (let page = 0; page < 20; page++) {
    const res = await rpc.getEvents(
      cursor
        ? { cursor, filters, limit: 100 }
        : { startLedger: Math.max(1, latest.sequence - WINDOW.ledgerLookback), filters, limit: 100 },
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
      const rawValue = StellarSdk.scValToNative(ev.value);
      const amount = (rawValue && typeof rawValue === "object" && "amount" in rawValue)
        ? rawValue.amount : rawValue;
      return {
        kind: topics[0] === "agent_pay" ? "agent-to-agent" : "payment",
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

async function getEurcVaultState() {
  try {
    const [balance, allPolicies] = await Promise.all([
      simulateRead(EURC_VAULT, "balance", [], OWNER),
      simulateRead(EURC_VAULT, "get_all_policies", [], OWNER),
    ]);
    return {
      vaultVersion: 2,
      versionNote: "EURC vault still runs vault v2 (no approval inbox / office hours / category caps)",
      asset: "EURC:GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO",
      token: EURC_CONTRACT,
      vault: EURC_VAULT,
      balanceStroops: balance.toString(),
      balanceEurc: fmtUsdc(balance),
      agents: (allPolicies ?? []).map(([address, policy]) => ({
        address,
        policy: policyView(policy),
      })),
    };
  } catch (err) {
    return { vault: EURC_VAULT, vaultVersion: 2, token: EURC_CONTRACT, error: String(err?.message ?? err) };
  }
}

async function getVaultState(payments) {
  const [balance, allPolicies, owner, latest] = await Promise.all([
    simulateRead(VAULT, "balance", [], OWNER),
    simulateRead(VAULT, "get_all_policies", [], OWNER),
    simulateRead(VAULT, "owner", [], OWNER),
    rpc.getLatestLedger(),
  ]);
  const agents = (allPolicies ?? []).map(([address, policy]) => ({
    address,
    policy: policyView(policy),
  }));
  const [pending, merchantCategories, v4, v5] = await Promise.all([
    getPendingApprovals(),
    getMerchantCategories(agents),
    getV4State(agents),
    getV5State(agents, payments),
  ]);
  return {
    network: "stellar:testnet",
    vault: VAULT,
    vaultVersion: VAULT_VERSION,
    wasmHash: VAULT_WASM_HASH,
    pendingApprovals: pending.pendingApprovals,
    ...(pending.pendingApprovalsError
      ? { pendingApprovalsError: pending.pendingApprovalsError } : {}),
    merchantCategories,
    ...v4,
    ...v5,
    owner,
    token: USDC_CONTRACT,
    balanceStroops: balance.toString(),
    balanceUsdc: fmtUsdc(balance),
    agents,
    agentCount: agents.length,
    latestLedger: latest.sequence,
    window: WINDOW,
    readAt: new Date().toISOString(),
  };
}

let cache = { at: 0, body: null };
/** Full live state, cached 8s and shared by every public endpoint. */
export async function getState() {
  if (Date.now() - cache.at < 8_000 && cache.body) return cache.body;
  const [payments, vault, eurcVault] = await Promise.all([
    getRecentPayEvents(WINDOW.paymentsMax),
    getVaultState([]),
    getEurcVaultState(),
  ]);
  // Reputation for merchants seen only in payments (not allowlisted).
  const extra = [...new Set(payments.map((x) => x.merchant).filter(Boolean))]
    .filter((m) => !(m in (vault.merchantReputation ?? {})));
  await Promise.all(extra.map(async (m) => {
    vault.merchantReputation[m] = await readAny(
      ["get_merchant_reputation", "get_reputation"],
      [StellarSdk.Address.fromString(m).toScVal()]);
  }));
  cache = { at: Date.now(), body: { ...vault, payments, eurcVault } };
  return cache.body;
}

// ---- HTTP helpers for the public read-only API ----------------------
export const ADDRESS_RE = /^G[A-Z2-7]{55}$/;

/** CORS + method guard. Returns true when the request is fully handled
 *  (OPTIONS preflight or non-GET), so handlers can return early. */
export function guardReadOnly(req, res) {
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-methods", "GET, OPTIONS");
  res.setHeader("access-control-allow-headers", "content-type");
  const method = String(req.method ?? "GET").toUpperCase();
  if (method === "OPTIONS") { res.status(204).send(""); return true; }
  if (method !== "GET") {
    res.setHeader("allow", "GET, OPTIONS");
    res.status(405).json({ error: "method not allowed", detail: "The Leash public API is read-only: use GET." });
    return true;
  }
  return false;
}

export function sendJson(res, body, { status = 200, maxAge = 8 } = {}) {
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", `public, s-maxage=${maxAge}, stale-while-revalidate=30`);
  res.status(status).send(JSON.stringify(body));
}

export function sendChainError(res, err) {
  res.setHeader("access-control-allow-origin", "*");
  res.status(502).json({
    error: "chain read failed",
    detail: String(err?.message ?? err).slice(0, 300),
  });
}

export const queryParam = (req, name) => {
  const v = req.query?.[name];
  return Array.isArray(v) ? v[0] : v;
};
