// @leash/agent — Leash SDK (Stellar testnet).
//
// Read a Leash vault's live state (balance, per-agent policies, recent
// payments) and build unsigned vault transactions for an owner or agent
// to sign with their own wallet/key. This package never holds, asks
// for, or prints a secret key: builders return XDR, signing is the
// caller's job (wallet extension, hardware wallet, or their own signer).
//
// The vault address is never hardcoded here. Pass it explicitly, or
// load it from a deployment config file (config/deployment.json, with
// deployment.json as the legacy fallback) via loadDeploymentConfig().
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
export const DEFAULT_RPC_URL = "https://soroban-testnet.stellar.org";
export const USDC_DECIMALS = 7;

export const CONTRACT_ERROR_NAMES = {
  1: "AlreadyInitialized", 2: "NotInitialized", 3: "InvalidAmount",
  4: "NoPolicy", 5: "Revoked", 6: "Expired", 7: "PerTxCapExceeded",
  8: "DailyCapExceeded", 9: "MerchantNotAllowed",
  10: "InsufficientBalance", 11: "InvalidPolicy", 12: "TooManyAgents",
};

/** Parse "Error(Contract, #7)" style text into {code, name}, or null. */
export function parseContractError(text) {
  const m = String(text ?? "").match(/Error\(Contract, #(\d+)\)/);
  if (!m) return null;
  const code = Number(m[1]);
  return { code, name: CONTRACT_ERROR_NAMES[code] ?? `ContractError#${code}` };
}

// ---------------------------------------------------------------- amounts

/**
 * Parse a human USDC amount ("5", "0.10", "0,10", "1,000.50") into
 * stroops (BigInt, 7 decimals). Rejects empty, zero/negative, more
 * than 7 decimal places, and junk — with a clear message.
 */
export function parseAmountToStroops(raw, label = "Amount") {
  const s = String(raw ?? "").trim().replace(/\s+/g, "");
  if (!s) throw new Error(`${label} is empty. Enter an amount, e.g. 5 or 0.10.`);
  if (s.startsWith("-")) throw new Error(`${label} must be more than zero.`);
  const hasComma = s.includes(",");
  const hasDot = s.includes(".");
  let normalized;
  if (hasComma && hasDot) {
    normalized = s.lastIndexOf(",") > s.lastIndexOf(".")
      ? s.replace(/\./g, "").replace(",", ".")
      : s.replace(/,/g, "");
  } else if (hasComma) {
    if ((s.match(/,/g) || []).length > 1)
      throw new Error(`${label} looks invalid: "${raw}". Use e.g. 0,10 or 0.10.`);
    normalized = s.replace(",", ".");
  } else {
    normalized = s;
  }
  if (!/^\d+(\.\d+)?$/.test(normalized))
    throw new Error(`${label} looks invalid: "${raw}". Use digits with . or , for decimals, e.g. 0.10.`);
  const [whole, frac = ""] = normalized.split(".");
  if (frac.length > USDC_DECIMALS)
    throw new Error(`${label} has too many decimal places (max ${USDC_DECIMALS} for USDC).`);
  const stroops = BigInt(whole) * 10_000_000n +
    BigInt((frac + "0000000").slice(0, USDC_DECIMALS) || "0");
  if (stroops <= 0n) throw new Error(`${label} must be more than zero.`);
  return stroops;
}

/** Format stroops as a plain decimal string: 500000n -> "0.05". */
export function formatStroops(stroops) {
  const v = BigInt(stroops);
  const sign = v < 0n ? "-" : "";
  const s = (v < 0n ? -v : v).toString().padStart(USDC_DECIMALS + 1, "0");
  const whole = s.slice(0, -USDC_DECIMALS);
  const frac = s.slice(-USDC_DECIMALS).replace(/0+$/, "");
  return sign + (frac ? `${whole}.${frac}` : whole);
}

const ADDRESS_RE = /^[GC][A-Z2-7]{55}$/;
export function assertAddress(value, label = "Address") {
  const a = String(value ?? "").trim();
  if (!ADDRESS_RE.test(a))
    throw new Error(`${label} is not a valid Stellar address (G… or C…, 56 characters).`);
  return a;
}

// ----------------------------------------------------------------- config

/**
 * Normalize a parsed deployment.json into a stable shape. Accepts both
 * the repo's deployment.json (vaultContractId) and an /api/state body
 * (vault). Throws on anything that is not Stellar testnet — this SDK
 * is testnet-only and refuses to silently point at mainnet.
 */
export function normalizeDeployment(raw, source = "deployment config") {
  if (!raw || typeof raw !== "object")
    throw new Error(`${source}: expected a JSON object.`);
  const network = raw.network ?? "stellar:testnet";
  if (network !== "stellar:testnet")
    throw new Error(`${source}: network "${network}" is not supported — Leash SDK is testnet-only (stellar:testnet).`);
  const vaultId = raw.vaultContractId ?? raw.vault ?? null;
  if (!vaultId) throw new Error(`${source}: missing vaultContractId.`);
  assertAddress(vaultId, `${source} vaultContractId`);
  return {
    network,
    version: raw.version ?? null,
    vaultId,
    owner: raw.owner ?? null,
    token: raw.token ?? null,
    merchant: raw.merchant ?? null,
    agents: raw.agents ?? {},
    source,
  };
}

/**
 * Load the deployment config. Search order: explicit `path`, then
 * $LEASH_DEPLOYMENT_CONFIG, then <root>/config/deployment.json, then
 * <root>/deployment.json (root defaults to the current directory and
 * then this package's repo root). Reading config/deployment.json first
 * means a new vault deployment lands by replacing that file — no code
 * change, no hardcoded contract id.
 */
export function loadDeploymentConfig({ path = null, root = null, env = process.env } = {}) {
  const repoRoot = new URL("../../", import.meta.url).pathname;
  // An explicit root scopes the search to that root only.
  const roots = root ? [root] : [process.cwd(), repoRoot];
  const candidates = [
    path,
    env?.LEASH_DEPLOYMENT_CONFIG || null,
    ...roots.flatMap((r) => [join(r, "config", "deployment.json"), join(r, "deployment.json")]),
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      let parsed;
      try {
        parsed = JSON.parse(readFileSync(candidate, "utf8"));
      } catch (err) {
        throw new Error(`${candidate}: invalid JSON (${err.message}).`);
      }
      return normalizeDeployment(parsed, candidate);
    }
  }
  throw new Error(
    "No deployment config found. Looked for config/deployment.json and deployment.json; " +
    "pass { path } or set LEASH_DEPLOYMENT_CONFIG.",
  );
}

// ----------------------------------------------------------------- policy

const jsonSafe = (v) =>
  JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));

/**
 * Display-ready view of a raw on-chain policy (snake_case fields, as
 * returned by the contract / /api/state). `spent_today` belongs to
 * `day_bucket`; once the UTC day rolls over the effective spend is 0
 * (the contract resets the counter on the agent's next payment).
 */
export function policyView(policy, nowMs = Date.now()) {
  if (!policy) return null;
  const p = jsonSafe(policy);
  const todayBucket = Math.floor(nowMs / 1000 / 86_400);
  const spent = Number(p.day_bucket) === todayBucket ? BigInt(p.spent_today ?? 0) : 0n;
  const dailyCap = BigInt(p.daily_cap ?? 0);
  const remaining = dailyCap > spent ? dailyCap - spent : 0n;
  return {
    ...p,
    perTxCapStroops: String(p.per_tx_cap ?? "0"),
    dailyCapStroops: dailyCap.toString(),
    perTxCapUsdc: formatStroops(p.per_tx_cap ?? 0),
    dailyCapUsdc: formatStroops(dailyCap),
    spentTodayStroops: spent.toString(),
    spentTodayUsdc: formatStroops(spent),
    remainingTodayStroops: remaining.toString(),
    remainingTodayUsdc: formatStroops(remaining),
    dailyUsedPct: dailyCap > 0n ? Number((spent * 10_000n) / dailyCap) / 100 : 0,
    status: p.revoked
      ? "revoked"
      : Number(p.expiry) * 1000 <= nowMs
        ? "expired"
        : "active",
  };
}

/**
 * Validate owner set-policy inputs before any signing prompt.
 * Amounts are human USDC strings. Returns normalized stroops/expiry.
 */
export function validatePolicyInput({ agent, perTxCap, dailyCap, expiryDays = 7, allowlist } = {}) {
  const agentAddress = assertAddress(agent, "Agent address");
  const perTxCapStroops = parseAmountToStroops(perTxCap, "Per-tx cap");
  const dailyCapStroops = parseAmountToStroops(dailyCap, "Daily cap");
  if (perTxCapStroops > dailyCapStroops)
    throw new Error(
      `Per-tx cap (${formatStroops(perTxCapStroops)} USDC) cannot be higher than the daily cap (${formatStroops(dailyCapStroops)} USDC).`,
    );
  const days = Number(expiryDays);
  if (!Number.isFinite(days) || days <= 0)
    throw new Error("Expiry must be a positive number of days.");
  const list = (Array.isArray(allowlist) ? allowlist : String(allowlist ?? "").split(","))
    .map((x) => String(x).trim()).filter(Boolean);
  if (!list.length)
    throw new Error("Merchant allowlist is empty. Add at least one merchant address.");
  return {
    agent: agentAddress,
    perTxCapStroops,
    dailyCapStroops,
    expirySecs: Math.floor(Date.now() / 1000) + Math.round(days * 86_400),
    allowlist: list.map((a, i) => assertAddress(a, `Allowlist address ${i + 1}`)),
  };
}

// -------------------------------------------------------------------- csv

/** RFC 4180 field quoting: quote when needed, double inner quotes. */
export function csvEscape(value) {
  const s = value == null ? "" : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const PAYMENT_CSV_COLUMNS = [
  "tx_hash", "closed_at", "ledger", "agent", "merchant",
  "amount_stroops", "amount_usdc", "explorer",
];

/**
 * Payments history (the /api/state / getPayments shape) as CSV text
 * with a header row and CRLF line endings. Extra fields on a payment
 * (e.g. a merchant note) are ignored unless listed in `columns` as
 * {key, header} pairs.
 */
export function paymentsToCsv(payments, columns = null) {
  const cols = columns ?? [
    { key: "txHash", header: "tx_hash" },
    { key: "closedAt", header: "closed_at" },
    { key: "ledger", header: "ledger" },
    { key: "agent", header: "agent" },
    { key: "merchant", header: "merchant" },
    { key: "amountStroops", header: "amount_stroops" },
    { key: "amountUsdc", header: "amount_usdc" },
    { key: "explorer", header: "explorer" },
  ];
  const lines = [cols.map((c) => csvEscape(c.header)).join(",")];
  for (const payment of payments ?? []) {
    lines.push(cols.map((c) => csvEscape(
      c.key === "amountUsdc" && payment.amountUsdc == null && payment.amountStroops != null
        ? formatStroops(payment.amountStroops)
        : payment[c.key],
    )).join(","));
  }
  return lines.join("\r\n") + "\r\n";
}


// ------------------------------------------------------------- v5 helpers
// Phase 9 (vault v5, in progress alongside this SDK): agent-to-agent
// pay, scheduled top-up, policy versions/rollback, team roles,
// merchant reputation, refund requests. Signatures follow the v5
// contract source (contracts/leash-vault); buildV5Tx() is the
// escape hatch. Nothing here claims a v5 vault is deployed —
// check deployment-v5.json / /api/state vaultVersion.

export const TEAM_ROLES = ["Admin", "Watcher", "Viewer"];

/** Validate a team role name (case-insensitive input, canonical out). */
export function normalizeTeamRole(role) {
  const found = TEAM_ROLES.find(
    (r) => r.toLowerCase() === String(role ?? "").trim().toLowerCase());
  if (!found)
    throw new Error(`Team role must be one of: ${TEAM_ROLES.join(", ")} (got "${role}").`);
  return found;
}

/** Human-allowance presets (kids/employees): same shape as templates/. */
export const HUMAN_ALLOWANCE_PRESETS = {
  "kids-weekly": {
    id: "kids-weekly", audience: "human", name: "Kids weekly allowance",
    perTxCapUsdc: "3.00", dailyCapUsdc: "3.00", expiryDays: 30,
    nearCapThresholdPct: 80,
    notes: ["Daily cap is the hard ceiling; a weekly top-up is an owner action, not automatic unless top-up is configured.",
      "Allowlist only merchants you approve; the child cannot pay anyone else."],
  },
  "employee-expenses": {
    id: "employee-expenses", audience: "human", name: "Employee expenses",
    perTxCapUsdc: "25.00", dailyCapUsdc: "50.00", expiryDays: 90,
    nearCapThresholdPct: 75,
    notes: ["For approved vendors only; keep receipts — the on-chain record proves amount/merchant/time, not business purpose.",
      "Revoke instantly when employment or the project ends."],
  },
};

/** Reputation banding for display. Score is owner-set on-chain (0-100
 *  assumed); this is a warning aid, not a trust guarantee. */
export function reputationView(score, minScore = null) {
  if (score == null) return { score: null, band: "unrated",
    warning: "No reputation score set for this merchant." };
  const n = Number(score);
  if (!Number.isFinite(n) || n < 0 || n > 100)
    throw new Error(`Reputation score must be 0-100, got "${score}".`);
  const band = n >= 80 ? "good" : n >= 50 ? "mixed" : "poor";
  const belowMin = minScore != null && n < Number(minScore);
  return { score: n, band, belowMin,
    warning: belowMin
      ? `Score ${n} is below the minimum ${minScore} — payments should be blocked on-chain.`
      : band === "poor" ? `Low reputation score (${n}/100) — review before paying.` : null };
}

/**
 * Policy what-if simulation: replay payments against a proposed
 * policy WITHOUT touching the chain. Pure/offline.
 * policy: {perTxCapUsdc, dailyCapUsdc, allowlist, expirySecs?,
 *          revoked?, spentTodayUsdc? (seed for the first UTC day)}
 * payments: [{merchant, amountUsdc|amountStroops, at? (ISO/ms/secs)}]
 *   replayed in given order; missing `at` uses `nowMs` for all.
 * Returns per-payment verdicts with contract-style reason names,
 * totals, and the first rejection. Mirrors caps/allowlist/expiry/
 * revoke only — office hours, categories, USD caps, freeze and
 * approval thresholds are NOT simulated (labeled in `notSimulated`).
 */
export function simulatePolicy(policy, payments, { nowMs = Date.now() } = {}) {
  if (!policy) throw new Error("simulatePolicy: policy is required.");
  const perTx = parseAmountToStroops(policy.perTxCapUsdc, "Per-tx cap");
  const daily = parseAmountToStroops(policy.dailyCapUsdc, "Daily cap");
  const allow = new Set((policy.allowlist ?? []).map((a) => assertAddress(a, "Allowlist address")));
  if (!allow.size) throw new Error("simulatePolicy: allowlist is empty.");
  const spentByDay = new Map();
  const seedDay = Math.floor(nowMs / 1000 / 86_400);
  if (policy.spentTodayUsdc != null)
    spentByDay.set(seedDay, parseAmountToStroops(policy.spentTodayUsdc, "Spent today"));
  const results = [];
  let acceptedStroops = 0n, rejectedStroops = 0n, firstRejection = null;
  (payments ?? []).forEach((payment, index) => {
    const merchant = assertAddress(payment.merchant, `Payment ${index + 1} merchant`);
    const amount = payment.amountStroops != null ? BigInt(payment.amountStroops)
      : parseAmountToStroops(payment.amountUsdc, `Payment ${index + 1} amount`);
    const atMs = payment.at == null ? nowMs
      : typeof payment.at === "number" ? (payment.at < 1e12 ? payment.at * 1000 : payment.at)
      : Date.parse(payment.at);
    if (!Number.isFinite(atMs)) throw new Error(`Payment ${index + 1}: invalid "at" time.`);
    const day = Math.floor(atMs / 1000 / 86_400);
    const spent = spentByDay.get(day) ?? 0n;
    let reason = null;
    if (policy.revoked) reason = "Revoked";
    else if (policy.expirySecs != null && Number(policy.expirySecs) * 1000 <= atMs) reason = "Expired";
    else if (!allow.has(merchant)) reason = "MerchantNotAllowed";
    else if (amount > perTx) reason = "PerTxCapExceeded";
    else if (spent + amount > daily) reason = "DailyCapExceeded";
    const accepted = reason === null;
    if (accepted) { spentByDay.set(day, spent + amount); acceptedStroops += amount; }
    else { rejectedStroops += amount; firstRejection ??= index; }
    results.push({ index, merchant, amountStroops: amount.toString(),
      amountUsdc: formatStroops(amount), at: new Date(atMs).toISOString(),
      dayBucket: day, accepted, reason,
      spentThatDayUsdc: formatStroops(spentByDay.get(day) ?? 0n),
      remainingThatDayUsdc: formatStroops(daily > (spentByDay.get(day) ?? 0n)
        ? daily - (spentByDay.get(day) ?? 0n) : 0n) });
  });
  return { results, firstRejection,
    acceptedCount: results.filter((r) => r.accepted).length,
    rejectedCount: results.filter((r) => !r.accepted).length,
    acceptedUsdc: formatStroops(acceptedStroops),
    rejectedUsdc: formatStroops(rejectedStroops),
    notSimulated: ["office-hours", "category-budgets", "usd-caps",
      "auto-freeze", "approval-threshold", "vault-balance"] };
}

/** Compare two proposed policies over the same payment replay. */
export function comparePolicies(policyA, policyB, payments, options = {}) {
  const a = simulatePolicy(policyA, payments, options);
  const b = simulatePolicy(policyB, payments, options);
  return { a, b, differingIndexes: a.results
    .filter((r, i) => r.accepted !== b.results[i].accepted).map((r) => r.index) };
}

/**
 * Bookkeeping/tax-style report over payment records (the getPayments
 * shape). Groups by agent, merchant and UTC month; optional year
 * filter. Amounts are token-face USDC — NO fiat conversion, NO tax
 * advice; give the export to your accountant as-is.
 */
export function taxReport(payments, { year = null, labels = {} } = {}) {
  const rows = [];
  const by = (map, key, stroops) => {
    const e = map.get(key) ?? { key, count: 0, stroops: 0n };
    e.count++; e.stroops += stroops; map.set(key, e);
  };
  const agents = new Map(), merchants = new Map(), months = new Map();
  let total = 0n;
  for (const p of payments ?? []) {
    const when = p.closedAt ?? p.at ?? null;
    const d = when ? new Date(when) : null;
    if (year != null && (!d || d.getUTCFullYear() !== Number(year))) continue;
    const stroops = p.amountStroops != null ? BigInt(p.amountStroops)
      : parseAmountToStroops(p.amountUsdc, "Payment amount");
    const month = d && !Number.isNaN(d) ? d.toISOString().slice(0, 7) : "unknown";
    rows.push({ date: d && !Number.isNaN(d) ? d.toISOString() : null, month,
      agent: p.agent ?? null, merchant: p.merchant ?? null,
      merchantLabel: labels[p.merchant] ?? null,
      amountStroops: stroops.toString(), amountUsdc: formatStroops(stroops),
      txHash: p.txHash ?? null, ledger: p.ledger ?? null, explorer: p.explorer ?? null });
    total += stroops;
    by(agents, p.agent ?? "unknown", stroops);
    by(merchants, p.merchant ?? "unknown", stroops);
    by(months, month, stroops);
  }
  const finish = (map) => [...map.values()]
    .sort((x, y) => (y.stroops > x.stroops ? 1 : -1))
    .map((e) => ({ key: e.key, label: labels[e.key] ?? null, count: e.count,
      totalStroops: e.stroops.toString(), totalUsdc: formatStroops(e.stroops) }));
  return { year: year == null ? null : Number(year), rows,
    byAgent: finish(agents), byMerchant: finish(merchants),
    byMonth: finish(months).sort((x, y) => x.key.localeCompare(y.key)),
    paymentCount: rows.length, grandTotalStroops: total.toString(),
    grandTotalUsdc: formatStroops(total),
    note: "Bookkeeping export only: token-face amounts, no fiat conversion, not tax advice. Bounded by the payment window supplied." };
}

/** taxReport rows as CSV (header + CRLF). */
export function taxReportToCsv(report) {
  const cols = [["date","date"],["month","month"],["agent","agent"],
    ["merchant","merchant"],["merchantLabel","merchant_label"],
    ["amountStroops","amount_stroops"],["amountUsdc","amount_usdc"],
    ["txHash","tx_hash"],["ledger","ledger"],["explorer","explorer"]];
  const lines = [cols.map(([, h]) => h).join(",")];
  for (const row of report.rows)
    lines.push(cols.map(([k]) => csvEscape(row[k])).join(","));
  lines.push(["TOTAL","","","","",report.grandTotalStroops,report.grandTotalUsdc,"","",""]
    .map(csvEscape).join(","));
  return lines.join("\r\n") + "\r\n";
}

// ----------------------------------------------------------------- client

async function loadStellarSdk(injected) {
  if (injected) return injected;
  return import("@stellar/stellar-sdk");
}

/**
 * Read-only vault client + unsigned-transaction builder.
 *
 * Options:
 *   vaultId        contract id (C…) — required unless `deployment` given
 *   deployment     normalized config from loadDeploymentConfig()
 *   sourceAddress  account used as simulation source (usually the owner)
 *   rpcUrl         Soroban RPC endpoint (testnet default)
 *   stateUrl       optional dashboard /api/state URL; when set, reads go
 *                  through it instead of RPC simulation
 *   fetchImpl      injectable fetch (tests)
 *   rpcImpl        injectable Soroban RPC server object (tests)
 *   stellarSdk     injectable @stellar/stellar-sdk module (tests)
 */
export class LeashClient {
  constructor({ vaultId = null, deployment = null, sourceAddress = null,
    rpcUrl = DEFAULT_RPC_URL, stateUrl = null, fetchImpl = null,
    rpcImpl = null, stellarSdk = null } = {}) {
    this.vaultId = vaultId ?? deployment?.vaultId ?? null;
    if (!this.vaultId)
      throw new Error("LeashClient: pass vaultId or a deployment config (see loadDeploymentConfig).");
    assertAddress(this.vaultId, "Vault contract id");
    this.sourceAddress = sourceAddress ?? deployment?.owner ?? null;
    this.rpcUrl = rpcUrl;
    this.stateUrl = stateUrl;
    this.fetch = fetchImpl ?? globalThis.fetch;
    this._rpcImpl = rpcImpl;
    this._stellarSdk = stellarSdk;
  }

  async _sdk() { return loadStellarSdk(this._stellarSdk); }

  async _rpc() {
    if (!this._rpcImpl) {
      const S = await this._sdk();
      this._rpcImpl = new S.rpc.Server(this.rpcUrl);
    }
    return this._rpcImpl;
  }

  _requireSource() {
    if (!this.sourceAddress)
      throw new Error("LeashClient: sourceAddress is required for RPC reads (pass the vault owner address).");
    return this.sourceAddress;
  }

  async _simulateRead(method, args = []) {
    const S = await this._sdk();
    const rpc = await this._rpc();
    const account = await rpc.getAccount(this._requireSource());
    const tx = new S.TransactionBuilder(account, {
      fee: "1000000", networkPassphrase: S.Networks.TESTNET,
    }).addOperation(new S.Contract(this.vaultId).call(method, ...args))
      .setTimeout(60).build();
    const sim = await rpc.simulateTransaction(tx);
    if (sim.error) {
      const err = new Error(`simulate ${method}: ${sim.error}`);
      err.contractError = parseContractError(sim.error);
      throw err;
    }
    return S.scValToNative(sim.result.retval);
  }

  async _fetchState() {
    const res = await this.fetch(this.stateUrl);
    if (!res.ok) throw new Error(`GET ${this.stateUrl} failed: HTTP ${res.status}`);
    return res.json();
  }

  /** Live vault state: balance, owner, every agent with its policy. */
  async getState() {
    if (this.stateUrl) {
      const body = await this._fetchState();
      return { ...body, agents: (body.agents ?? []).map((a) => ({
        address: a.address, policy: policyView(a.policy),
      })) };
    }
    const [balance, allPolicies, owner, latest] = await Promise.all([
      this._simulateRead("balance"),
      this._simulateRead("get_all_policies"),
      this._simulateRead("owner"),
      (await this._rpc()).getLatestLedger(),
    ]);
    const agents = (allPolicies ?? []).map(([address, policy]) => ({
      address, policy: policyView(policy),
    }));
    return {
      network: "stellar:testnet",
      vault: this.vaultId,
      owner,
      balanceStroops: balance.toString(),
      balanceUsdc: formatStroops(balance),
      agents,
      agentCount: agents.length,
      latestLedger: latest.sequence,
      readAt: new Date().toISOString(),
    };
  }

  /** One agent's policy view, or null if it has no policy. */
  async getPolicy(agent) {
    assertAddress(agent, "Agent address");
    if (this.stateUrl) {
      const state = await this.getState();
      return state.agents.find((a) => a.address === agent)?.policy ?? null;
    }
    const S = await this._sdk();
    const policy = await this._simulateRead(
      "get_policy", [S.Address.fromString(agent).toScVal()]);
    return policyView(policy);
  }

  /**
   * Recent vault `pay` events, newest first. RPC scans a bounded
   * ledger window (~9k ledgers ≈ 12h); older history lives on the
   * explorer. This is an activity feed, not a full ledger export.
   */
  async getPayments(limit = 10) {
    if (this.stateUrl) {
      const body = await this._fetchState();
      return (body.payments ?? []).slice(0, limit);
    }
    const S = await this._sdk();
    const rpc = await this._rpc();
    const latest = await rpc.getLatestLedger();
    const payTopic = S.xdr.ScVal.scvSymbol("pay").toXDR("base64");
    const filters = [{ type: "contract", contractIds: [this.vaultId],
      topics: [[payTopic, "*", "*"]] }];
    const found = [];
    let cursor;
    for (let page = 0; page < 20; page++) {
      const res = await rpc.getEvents(cursor
        ? { cursor, filters, limit: 100 }
        : { startLedger: Math.max(1, latest.sequence - 9_000), filters, limit: 100 });
      found.push(...(res.events ?? []));
      if (!res.cursor || res.cursor === cursor) break;
      cursor = res.cursor;
      if ((res.events?.at(-1)?.ledger ?? 0) >= latest.sequence) break;
    }
    return found.map((ev) => {
      const topics = ev.topic.map((t) => S.scValToNative(t));
      const amount = S.scValToNative(ev.value);
      return {
        txHash: ev.txHash,
        ledger: ev.ledger,
        closedAt: ev.ledgerClosedAt,
        agent: topics[1] ?? null,
        merchant: topics[2] ?? null,
        amountStroops: amount.toString(),
        amountUsdc: formatStroops(amount),
        explorer: `https://stellar.expert/explorer/testnet/tx/${ev.txHash}`,
      };
    }).sort((a, b) => b.ledger - a.ledger).slice(0, limit);
  }

  /** Payments history as CSV text (see paymentsToCsv). */
  async getPaymentsCsv(limit = 100) {
    return paymentsToCsv(await this.getPayments(limit));
  }

  // ------------------------------------------------------- tx builders
  // Each returns { method, vaultId, sourceAddress, xdr, summary } with
  // an UNSIGNED, unprepared transaction. Prepare + sign with your own
  // wallet/signer, then submit. Nothing here touches a secret key.

  async _buildTx(sourceAddress, method, args, summary) {
    assertAddress(sourceAddress, "Source address");
    const S = await this._sdk();
    const rpc = await this._rpc();
    const account = await rpc.getAccount(sourceAddress);
    const tx = new S.TransactionBuilder(account, {
      fee: "1000000", networkPassphrase: S.Networks.TESTNET,
    }).addOperation(new S.Contract(this.vaultId).call(method, ...args))
      .setTimeout(120).build();
    return { method, vaultId: this.vaultId, sourceAddress, xdr: tx.toXDR(), summary };
  }

  async _args(build) {
    const S = await this._sdk();
    const addr = (a) => S.Address.fromString(assertAddress(a)).toScVal();
    const i128 = (n) => S.nativeToScVal(BigInt(n), { type: "i128" });
    return build(S, addr, i128);
  }

  /** Agent pays a merchant from the vault (policy enforced on-chain). */
  async buildPayTx({ agent, merchant, amountUsdc = null, amountStroops = null }) {
    const stroops = amountStroops != null ? BigInt(amountStroops)
      : parseAmountToStroops(amountUsdc, "Payment amount");
    if (stroops <= 0n) throw new Error("Payment amount must be more than zero.");
    const args = await this._args((_S, addr, i128) => [addr(agent), addr(merchant), i128(stroops)]);
    return this._buildTx(agent, "pay", args,
      `pay ${formatStroops(stroops)} USDC to ${merchant}`);
  }

  /** Owner sets/replaces an agent policy (also reinstates a revoked agent). */
  async buildSetPolicyTx({ owner, agent, perTxCap, dailyCap, expiryDays = 7, allowlist }) {
    const v = validatePolicyInput({ agent, perTxCap, dailyCap, expiryDays, allowlist });
    const args = await this._args((S, addr, i128) => [
      addr(v.agent), i128(v.perTxCapStroops), i128(v.dailyCapStroops),
      S.nativeToScVal(BigInt(v.expirySecs), { type: "u64" }),
      S.xdr.ScVal.scvVec(v.allowlist.map(addr)),
    ]);
    return this._buildTx(owner, "set_policy", args,
      `set policy for ${v.agent}: per-tx ${formatStroops(v.perTxCapStroops)} / daily ${formatStroops(v.dailyCapStroops)} USDC, ${v.allowlist.length} merchant(s) allowlisted`);
  }

  /** Owner revokes one agent (other agents are unaffected). */
  async buildRevokeTx({ owner, agent }) {
    const args = await this._args((_S, addr) => [addr(agent)]);
    return this._buildTx(owner, "revoke", args, `revoke agent ${agent}`);
  }

  /** Deposit vault funds from `from` (any funder; usually the owner). */
  async buildDepositTx({ from, amountUsdc }) {
    const stroops = parseAmountToStroops(amountUsdc, "Deposit amount");
    const args = await this._args((_S, addr, i128) => [addr(from), i128(stroops)]);
    return this._buildTx(from, "deposit", args, `deposit ${formatStroops(stroops)} USDC`);
  }

  /** Owner withdraws vault funds to `to`. */
  async buildWithdrawTx({ owner, to, amountUsdc }) {
    const stroops = parseAmountToStroops(amountUsdc, "Withdraw amount");
    const args = await this._args((_S, addr, i128) => [addr(to), i128(stroops)]);
    return this._buildTx(owner, "withdraw", args,
      `withdraw ${formatStroops(stroops)} USDC to ${to}`);
  }

  /** v4 state: subscriptions, escrows, budget links, dead-man,
   *  multi-sig, oracle, escrow reserve (best-effort per read). */
  async getV4State() {
    if (this.stateUrl) {
      const body = await this._fetchState();
      return { subscriptions: body.subscriptions ?? [], escrows: body.escrows ?? [],
        budgetLinks: body.budgetLinks ?? [], deadman: body.deadman ?? null,
        multisig: body.multisig ?? null, oracle: body.oracle ?? null,
        freeze: body.freeze ?? {}, escrowReservedStroops: body.escrowReservedStroops ?? "0" };
    }
    const read = async (m) => { try { return await this._simulateRead(m); } catch { return null; } };
    const [subscriptions, escrows, budgetLinks, deadman, multisig, oracle, reserved] =
      await Promise.all(["get_subscriptions","get_escrows","get_budget_links","get_deadman",
        "get_multisig","get_oracle","escrow_reserved"].map(read));
    const safe = (v) => JSON.parse(JSON.stringify(v ?? null, (_k, x) => typeof x === "bigint" ? x.toString() : x));
    return { subscriptions: safe(subscriptions) ?? [], escrows: safe(escrows) ?? [],
      budgetLinks: (safe(budgetLinks) ?? []).map(({ code_hash, ...r }) => r),
      deadman: safe(deadman), multisig: safe(multisig), oracle: safe(oracle),
      escrowReservedStroops: String(reserved ?? "0") };
  }

  /** Generic v4 unsigned-tx builder. args: array of
   *  {addr}|{i128}|{u64}|{u32}|{symbol}|{bool}|{bytesHex}|{void} descriptors. */
  async buildV4Tx({ source, method, args = [], summary = method }) {
    const S = await this._sdk();
    const enc = (a) => {
      if (a.addr) return S.Address.fromString(assertAddress(a.addr)).toScVal();
      if (a.i128 != null) return S.nativeToScVal(BigInt(a.i128), { type: "i128" });
      if (a.u64 != null) return S.nativeToScVal(BigInt(a.u64), { type: "u64" });
      if (a.u32 != null) return S.nativeToScVal(a.u32, { type: "u32" });
      if (a.symbol) return S.nativeToScVal(a.symbol, { type: "symbol" });
      if (a.bool != null) return S.nativeToScVal(Boolean(a.bool), { type: "bool" });
      if (a.bytesHex) return S.xdr.ScVal.scvBytes(Buffer.from(a.bytesHex, "hex"));
      if (a.string != null) return S.nativeToScVal(String(a.string), { type: "string" });
      if (a.vecAddr) return S.xdr.ScVal.scvVec(a.vecAddr.map((x) =>
        S.Address.fromString(assertAddress(x)).toScVal()));
      // Soroban #[contracttype] unit enum: Vec[Symbol(variant)]
      if (a.enum) return S.xdr.ScVal.scvVec([S.xdr.ScVal.scvSymbol(a.enum)]);
      if (a.void) return S.xdr.ScVal.scvVoid();
      throw new Error("buildV4Tx: unknown arg descriptor " + JSON.stringify(a));
    };
    return this._buildTx(source, method, args.map(enc), summary);
  }
  buildSetFreezeConfigTx({ owner, agent, maxCount, windowSecs, freezeSecs }) {
    return this.buildV4Tx({ source: owner, method: "set_freeze_config",
      args: [{ addr: agent }, { u32: maxCount }, { u64: windowSecs }, { u64: freezeSecs }],
      summary: `auto-freeze ${agent}: max ${maxCount}/${windowSecs}s, freeze ${freezeSecs}s` });
  }
  buildSetUsdCapsTx({ owner, agent, perTxUsd, dailyUsd }) {
    return this.buildV4Tx({ source: owner, method: "set_usd_caps",
      args: [{ addr: agent }, { i128: parseAmountToStroops(perTxUsd, "Per-tx USD cap") },
        { i128: parseAmountToStroops(dailyUsd, "Daily USD cap") }],
      summary: `USD caps ${agent}: $${perTxUsd}/tx, $${dailyUsd}/day` });
  }
  buildCreateSubscriptionTx({ owner, agent, merchant, amountUsdc, intervalSecs, firstDue, expiry }) {
    return this.buildV4Tx({ source: owner, method: "create_subscription",
      args: [{ addr: agent }, { addr: merchant }, { i128: parseAmountToStroops(amountUsdc, "Subscription amount") },
        { u64: intervalSecs }, { u64: firstDue }, { u64: expiry }],
      summary: `subscription ${amountUsdc} USDC every ${intervalSecs}s to ${merchant}` });
  }
  buildEscrowHoldTx({ agent, merchant, amountUsdc, releaseAfter, expiry }) {
    return this.buildV4Tx({ source: agent, method: "escrow_hold",
      args: [{ addr: agent }, { addr: merchant }, { i128: parseAmountToStroops(amountUsdc, "Escrow amount") },
        { u64: releaseAfter }, { u64: expiry }],
      summary: `escrow hold ${amountUsdc} USDC for ${merchant}` });
  }


  // ---------------------------------------------------------- v5 (phase 9)
  // Defensive wiring to the v5 spec; see docs/INTEGRATION.md for the
  // signature assumptions. Readers are best-effort: on a v4 vault the
  // method does not exist and they return null/[] instead of throwing,
  // so dashboards/CLIs degrade honestly. Builders only build XDR.

  /** Generic v5 builder (same descriptors as buildV4Tx + string/vecAddr). */
  buildV5Tx(input) { return this.buildV4Tx(input); }

  async _readV5(method, args = []) {
    if (this.stateUrl) return undefined; // caller maps /api/state keys
    try { return jsonSafe(await this._simulateRead(method, args)); }
    catch { return null; }
  }
  async _addrArg(a) { const S = await this._sdk();
    return S.Address.fromString(assertAddress(a)).toScVal(); }

  /** Agent-to-agent payment under the paying agent's policy.
   *  Assumed: pay_agent(agent, to_agent, amount). */
  buildPayAgentTx({ agent, toAgent, amountUsdc = null, amountStroops = null }) {
    const stroops = amountStroops != null ? BigInt(amountStroops)
      : parseAmountToStroops(amountUsdc, "Payment amount");
    if (stroops <= 0n) throw new Error("Payment amount must be more than zero.");
    if (agent === toAgent) throw new Error("Agent cannot pay itself.");
    return this.buildV5Tx({ source: agent, method: "pay_agent",
      args: [{ addr: agent }, { addr: toAgent }, { i128: stroops }],
      summary: `pay agent ${toAgent} ${formatStroops(stroops)} USDC (agent-to-agent, policy-checked)` });
  }

  /** Scheduled top-up. Contract: set_topup(amount, interval_secs,
   *  first_due, max_total); get_topup(); cancel_topup();
   *  execute_topup() transfer_from's the owner's SAC allowance
   *  (buildTokenApproveTx first). max_total caps lifetime top-ups. */
  buildSetTopupConfigTx({ owner, amountUsdc, intervalSecs, firstDueSecs = null, maxTotalUsdc }) {
    if (!Number.isInteger(intervalSecs) || intervalSecs < 60)
      throw new Error("Top-up interval must be at least 60 seconds.");
    const firstDue = firstDueSecs ?? Math.floor(Date.now() / 1000) + intervalSecs;
    return this.buildV5Tx({ source: owner, method: "set_topup",
      args: [{ i128: parseAmountToStroops(amountUsdc, "Top-up amount") },
        { u64: intervalSecs }, { u64: firstDue },
        { i128: parseAmountToStroops(maxTotalUsdc, "Top-up max total") }],
      summary: `scheduled top-up ${amountUsdc} USDC every ${intervalSecs}s, lifetime cap ${maxTotalUsdc} USDC` });
  }
  /** Anyone/keeper executes a due top-up: execute_topup(). */
  buildExecuteTopupTx({ caller }) {
    return this.buildV5Tx({ source: caller, method: "execute_topup", args: [],
      summary: "execute scheduled top-up (transfer_from owner allowance)" });
  }
  buildCancelTopupTx({ owner }) {
    return this.buildV5Tx({ source: owner, method: "cancel_topup", args: [],
      summary: "cancel scheduled top-up" });
  }
  async getTopupConfig() {
    if (this.stateUrl) { const b = await this._fetchState(); return b.topupConfig ?? b.topup ?? null; }
    return (await this._readV5("get_topup")) ?? this._readV5("get_topup_config");
  }

  /** SAC approve: owner allows `spender` (the vault) to transfer_from.
   *  Builds against the TOKEN contract, not the vault. Amount/expiry
   *  are explicit — never unlimited by default. */
  async buildTokenApproveTx({ owner, token, spender = null, amountUsdc, expirationLedger }) {
    assertAddress(token, "Token contract id");
    if (!Number.isInteger(expirationLedger) || expirationLedger <= 0)
      throw new Error("expirationLedger (u32) is required for a SAC allowance.");
    const S = await this._sdk(); const rpc = await this._rpc();
    const account = await rpc.getAccount(assertAddress(owner, "Owner address"));
    const stroops = parseAmountToStroops(amountUsdc, "Allowance amount");
    const tx = new S.TransactionBuilder(account, {
      fee: "1000000", networkPassphrase: S.Networks.TESTNET,
    }).addOperation(new S.Contract(token).call("approve",
      S.Address.fromString(owner).toScVal(),
      S.Address.fromString(assertAddress(spender ?? this.vaultId, "Spender")).toScVal(),
      S.nativeToScVal(stroops, { type: "i128" }),
      S.nativeToScVal(expirationLedger, { type: "u32" })))
      .setTimeout(120).build();
    return { method: "approve", vaultId: token, sourceAddress: owner, xdr: tx.toXDR(),
      summary: `approve vault to transfer_from up to ${formatStroops(stroops)} USDC until ledger ${expirationLedger}` };
  }

  /** Policy version history / rollback. Assumed:
   *  get_policy_versions(agent), rollback_policy(agent, version:u64). */
  async getPolicyVersions(agent) {
    if (this.stateUrl) {
      const body = await this._fetchState();
      return body.policyVersions?.[agent] ?? null;
    }
    return this._readV5("get_policy_versions", [await this._addrArg(agent)]);
  }
  buildRollbackPolicyTx({ owner, caller = null, agent, version }) {
    if (!Number.isInteger(version) || version <= 0)
      throw new Error("Policy version must be a positive integer.");
    return this.buildV5Tx({ source: caller ?? owner, method: "rollback_policy",
      args: [{ addr: caller ?? owner }, { addr: agent }, { u64: version }],
      summary: `roll back policy for ${agent} to version ${version}` });
  }

  /** Team roles. Assumed (shared with dashboard):
   *  set_role(member, role:Role enum Admin|Watcher|Viewer|None),
   *  get_role(member), list_team(). Watcher/Viewer are read-only. */
  buildSetTeamRoleTx({ owner, member, role }) {
    const canonical = normalizeTeamRole(role);
    return this.buildV5Tx({ source: owner, method: "set_role",
      args: [{ addr: member }, { enum: canonical }],
      summary: `set team role ${canonical} for ${member}` });
  }
  buildRemoveTeamMemberTx({ owner, member }) {
    return this.buildV5Tx({ source: owner, method: "set_role",
      args: [{ addr: member }, { enum: "None" }],
      summary: `remove team member ${member} (role None)` });
  }
  async getTeamMembers() {
    if (this.stateUrl) { const b = await this._fetchState(); return b.roles ?? b.team ?? null; }
    return (await this._readV5("list_team")) ?? this._readV5("get_roles");
  }
  async getTeamRole(member) {
    if (this.stateUrl) {
      const b = await this._fetchState();
      const team = b.roles ?? b.team ?? [];
      return team.find?.((m) => (m.member ?? m[0]) === member) ?? null;
    }
    const a = await this._addrArg(member);
    return (await this._readV5("get_role", [a])) ?? this._readV5("get_team_role", [a]);
  }

  /** Merchant reputation. Assumed (shared with dashboard):
   *  set_merchant_reputation(merchant, score:u32, flagged:bool),
   *  get_merchant_reputation(merchant), set_min_reputation(score:u32)
   *  vault-wide. */
  buildSetMerchantReputationTx({ owner, merchant, score, flagged = false }) {
    reputationView(score); // validates 0-100
    return this.buildV5Tx({ source: owner, method: "set_merchant_reputation",
      args: [{ addr: merchant }, { u32: Number(score) }, { bool: flagged }],
      summary: `set merchant reputation ${score}/100${flagged ? " (flagged)" : ""} for ${merchant}` });
  }
  buildSetMinReputationTx({ owner, minScore }) {
    reputationView(minScore);
    return this.buildV5Tx({ source: owner, method: "set_min_reputation",
      args: [{ u32: Number(minScore) }],
      summary: `minimum merchant reputation ${minScore}/100 (vault-wide)` });
  }
  buildClearMerchantReputationTx({ owner, merchant }) {
    return this.buildV5Tx({ source: owner, method: "clear_merchant_reputation",
      args: [{ addr: merchant }], summary: `clear merchant reputation for ${merchant}` });
  }
  async getMinReputation() {
    if (this.stateUrl) return (await this._fetchState()).minReputation ?? null;
    return this._readV5("get_min_reputation");
  }
  async getMerchantReputation(merchant, { minScore = null } = {}) {
    let raw;
    if (this.stateUrl) {
      const body = await this._fetchState();
      raw = body.merchantReputation?.[merchant] ?? body.reputation?.[merchant] ?? null;
    } else raw = await this._readV5("get_merchant_reputation", [await this._addrArg(merchant)]);
    const score = raw == null ? null
      : raw && typeof raw === "object" ? (raw.score ?? null) : raw;
    const flagged = raw && typeof raw === "object" ? Boolean(raw.flagged) : false;
    const view = reputationView(score, minScore);
    return { merchant, raw, flagged, ...view,
      warning: flagged ? "Merchant is flagged by the vault owner." : view.warning };
  }

  /** Refund requests. Contract: request_refund(caller, agent,
   *  merchant, amount, ref_hash:BytesN<32>), approve_refund(id),
   *  reject_refund(id), cancel_refund(caller, id),
   *  get_pending_refunds(). ref_hash is an opaque reference (e.g.
   *  hash of the original payment tx), not verified on-chain.
   *  A request moves no funds until approved. */
  buildRequestRefundTx({ agent, caller = null, merchant, amountUsdc, refHashHex = "00".repeat(32) }) {
    if (!/^[0-9a-fA-F]{64}$/.test(refHashHex))
      throw new Error("refHashHex must be 32 bytes of hex (64 characters).");
    return this.buildV5Tx({ source: caller ?? agent, method: "request_refund",
      args: [{ addr: caller ?? agent }, { addr: agent }, { addr: merchant },
        { i128: parseAmountToStroops(amountUsdc, "Refund amount") },
        { bytesHex: refHashHex }],
      summary: `request refund of ${amountUsdc} USDC from ${merchant}` });
  }
  buildCancelRefundTx({ caller, id }) {
    return this.buildV5Tx({ source: caller, method: "cancel_refund",
      args: [{ addr: caller }, { u64: id }],
      summary: `cancel refund request ${id}` });
  }
  buildApproveRefundTx({ caller, id }) {
    return this.buildV5Tx({ source: caller, method: "approve_refund",
      args: [{ u64: id }], summary: `approve refund request ${id}` });
  }
  buildRejectRefundTx({ caller, id }) {
    return this.buildV5Tx({ source: caller, method: "reject_refund",
      args: [{ u64: id }], summary: `reject refund request ${id}` });
  }
  async getRefundRequests() {
    if (this.stateUrl) { const b = await this._fetchState(); return b.refundRequests ?? b.refunds ?? null; }
    return (await this._readV5("get_pending_refunds")) ?? this._readV5("get_refund_requests");
  }

  /** v5 state bundle (best-effort; nulls on a pre-v5 vault). */
  async getV5State() {
    if (this.stateUrl) {
      const b = await this._fetchState();
      return { topup: b.topupConfig ?? b.topup ?? null,
        team: b.roles ?? b.team ?? null,
        refunds: b.refundRequests ?? b.refunds ?? null,
        reputation: b.merchantReputation ?? b.reputation ?? null,
        minReputation: b.minReputation ?? null,
        policyVersions: b.policyVersions ?? null,
        available: b.v5Available ?? null };
    }
    const [topup, team, refunds] = await Promise.all([
      this.getTopupConfig(), this.getTeamMembers(), this.getRefundRequests()]);
    return { topup, team, refunds,
      available: topup !== null || team !== null || refunds !== null };
  }

  /**
   * Prepare a built tx, hand the prepared XDR to your `sign` callback
   * (must return signed XDR), submit, and poll to a final status.
   * The signer is yours — this SDK never sees a secret key.
   */
  async submitWithSigner(built, sign, { pollMs = 2000, maxPolls = 30 } = {}) {
    if (typeof sign !== "function")
      throw new Error("submitWithSigner: sign(xdr) callback is required.");
    const S = await this._sdk();
    const rpc = await this._rpc();
    const tx = S.TransactionBuilder.fromXDR(built.xdr, S.Networks.TESTNET);
    let prepared;
    try {
      prepared = await rpc.prepareTransaction(tx);
    } catch (err) {
      const e = new Error(`${built.method} rejected in simulation: ${err.message ?? err}`);
      e.contractError = parseContractError(err.message ?? err);
      e.simulationOnly = true;
      throw e;
    }
    const signedXdr = await sign(prepared.toXDR());
    if (!signedXdr || typeof signedXdr !== "string")
      throw new Error("Signer returned no signed transaction. Nothing was sent.");
    const sent = await rpc.sendTransaction(
      S.TransactionBuilder.fromXDR(signedXdr, S.Networks.TESTNET));
    if (sent.status === "ERROR")
      throw new Error(`send ${built.method} failed: ${JSON.stringify(sent).slice(0, 300)}`);
    let result = await rpc.getTransaction(sent.hash);
    for (let i = 0; result.status === "NOT_FOUND" && i < maxPolls; i++) {
      await new Promise((r) => setTimeout(r, pollMs));
      result = await rpc.getTransaction(sent.hash);
    }
    return { hash: sent.hash, status: result.status };
  }
}

/** Convenience: client wired from a deployment config file. */
export function clientFromConfig(options = {}) {
  const deployment = loadDeploymentConfig(options);
  return new LeashClient({ deployment, ...options.client });
}
