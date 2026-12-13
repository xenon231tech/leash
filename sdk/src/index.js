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
