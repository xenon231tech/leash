// Leash live state — Vercel serverless version of dashboard/server.mjs
// /api/state. Read-only Stellar testnet queries (Soroban RPC simulate +
// getEvents). No secrets: owner actions sign in-browser via Varial (formerly Freighter).
// Logic mirrors shared/chain.mjs (kept self-contained for deployment).
// Vault v3 is multi-agent: state lists every registered agent with
// its own policy (caps, spent today, status, approval threshold,
// office hours, category caps), the owner approval inbox
// (pendingApprovals), and merchant categories. Response stays
// backward compatible: v3 data is additive. The EURC vault still
// runs v2 and is labeled as such.
import * as StellarSdk from "@stellar/stellar-sdk";

const NETWORK_PASSPHRASE = StellarSdk.Networks.TESTNET;
const RPC_URL = process.env.SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org";
const USDC_CONTRACT = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const USDC_DECIMALS = 7;
const VAULT =
  process.env.VAULT_CONTRACT_ID ??
  "CD7C5KAMUDWVBZ524IPFFIGQDJNXO4FZLA5LIEFCWILQC7OKIJBCBM7W";
const EURC_CONTRACT = "CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ";
const EURC_VAULT =
  process.env.EURC_VAULT_CONTRACT_ID ??
  "CCAABMKS2JNKRESVGUGJC4FKQVZ3Q45MUHYVMCF33QMUHR2ZE74AF6FD";
const VAULT_WASM_HASH =
  "d54e7b0817f646006e5e2945bb8356aedf5786baed48ffb2dffb3d9bfddad10f";
const OWNER =
  process.env.OWNER_ADDRESS ??
  "GDOEW2OAKV7O5ROZJ3AOCA3W7XJJ3FKBI2BXI57L2UCLHJEKHDAKNEKV";

const rpc = new StellarSdk.rpc.Server(RPC_URL);
const fmtUsdc = (stroops) =>
  (Number(BigInt(stroops)) / 10 ** USDC_DECIMALS)
    .toFixed(7)
    .replace(/0+$/, "")
    .replace(/\.$/, ".0");
const jsonSafe = (v) =>
  JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));

async function simulateRead(contractId, method, args, sourceAddress) {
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

/** Mirrors policyView in shared/chain.mjs. */
function policyView(policy) {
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

function pendingStatusName(status) {
  if (typeof status === "string") return status;
  if (Array.isArray(status)) return String(status[0] ?? "Pending");
  if (status && typeof status === "object") return Object.keys(status)[0] ?? "Pending";
  return "Pending";
}

/** Owner approval inbox (v3). Best-effort: never breaks state. */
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
          status: pendingStatusName(p.status),
        };
      }),
    };
  } catch (err) {
    return { pendingApprovals: [],
      pendingApprovalsError: String(err?.message ?? err).slice(0, 200) };
  }
}

/** Merchant -> category for allowlisted merchants (v3). Best-effort. */
async function getMerchantCategories(agents) {
  const merchants = [...new Set(agents.flatMap((a) => a.policy?.allowlist ?? []))];
  const entries = await Promise.all(merchants.map(async (merchant) => {
    try {
      const category = await simulateRead(VAULT, "get_merchant_category",
        [StellarSdk.Address.fromString(merchant).toScVal()], OWNER);
      return [merchant, category ?? null];
    } catch { return [merchant, null]; }
  }));
  return Object.fromEntries(entries);
}

async function getV4State(agents) {
  const read = async (method, args = []) => {
    try { return jsonSafe(await simulateRead(VAULT, method, args, OWNER)); }
    catch { return null; }
  };
  const [subscriptions, escrows, budgetLinks, deadman, multisig, oracle, escrowReserved] =
    await Promise.all([
      read("get_subscriptions"), read("get_escrows"), read("get_budget_links"),
      read("get_deadman"), read("get_multisig"), read("get_oracle"), read("escrow_reserved"),
    ]);
  const freeze = {};
  await Promise.all(agents.map(async (a) => {
    const arg = [StellarSdk.Address.fromString(a.address).toScVal()];
    const [cfg, st, usd] = await Promise.all([
      read("get_freeze_config", arg), read("get_freeze_state", arg), read("get_usd_caps", arg)]);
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

async function getVaultState() {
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
  const [pending, merchantCategories, v4] = await Promise.all([
    getPendingApprovals(),
    getMerchantCategories(agents),
    getV4State(agents),
  ]);
  return {
    network: "stellar:testnet",
    vault: VAULT,
    vaultVersion: 4,
    wasmHash: VAULT_WASM_HASH,
    pendingApprovals: pending.pendingApprovals,
    ...(pending.pendingApprovalsError
      ? { pendingApprovalsError: pending.pendingApprovalsError } : {}),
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

async function getRecentPayEvents(limit = 10) {
  const latest = await rpc.getLatestLedger();
  const payTopic = StellarSdk.xdr.ScVal.scvSymbol("pay").toXDR("base64");
  const filters = [
    { type: "contract", contractIds: [VAULT], topics: [[payTopic, "*", "*"]] },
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

/** Second-asset (EURC) vault state, best-effort: never breaks USDC state. */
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

let cache = { at: 0, body: null };

export default async function handler(req, res) {
  try {
    if (Date.now() - cache.at >= 8_000 || !cache.body) {
      const [vault, payments, eurcVault] = await Promise.all([
        getVaultState(),
        getRecentPayEvents(50),
        getEurcVaultState(),
      ]);
      cache = { at: Date.now(), body: { ...vault, payments, eurcVault } };
    }
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "public, s-maxage=8, stale-while-revalidate=30");
    res.status(200).send(JSON.stringify(cache.body));
  } catch (err) {
    res.status(502).json({
      error: "chain read failed",
      detail: String(err?.message ?? err),
    });
  }
}
