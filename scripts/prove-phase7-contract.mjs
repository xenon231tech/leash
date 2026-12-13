// Leash phase 7 contract proof (testnet only): deploy vault v3 and
// prove on-chain, with tx hashes:
//   normal pay · above-threshold request -> owner approve -> paid ·
//   above-threshold reject · above-threshold TTL expire ·
//   office-hours rejection (window excluding current UTC hour, then
//   fixed) · category-cap rejection · rogue overspend rejection ·
//   direct above-threshold pay rejection · revoke isolation (B keeps
//   paying while A is revoked).
// Rejections are proven both by simulation (exact contract error) and,
// where a footprint can be captured from a valid-shaped call, by a
// real failed transaction included on-chain.
//
// The v3 demo vault is USDC; the contract stays token-generic (the
// EURC vault keeps running v2 until it is redeployed with this wasm).
// The v2 USDC vault is left untouched (dashboard still points at it);
// demo state is recreated here from the owner's own testnet USDC.
//
// Secrets: ~/.config/stellar-allowance/*.secret (mode 600), loaded via
// scripts/lib.mjs, never printed. Build first:
//   stellar contract build   (in contracts/leash-vault)
// Run: node scripts/prove-phase7-contract.mjs
// Resume a previous run's vault instead of deploying a new one:
//   RESUME=1 node scripts/prove-phase7-contract.mjs
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import * as StellarSdk from "@stellar/stellar-sdk";
import {
  loadKeypair, balances, rpc, NETWORK_PASSPHRASE, USDC_CONTRACT, usdc, fmtUsdc,
} from "./lib.mjs";
import { addrScVal, i128ScVal, simulateRead } from "../shared/chain.mjs";

const WASM_PATH = new URL(
  "../contracts/leash-vault/target/wasm32v1-none/release/leash_vault.wasm",
  import.meta.url,
).pathname;
const DEPLOYMENT_PATH = new URL("../deployment-v3.json", import.meta.url);
const PREVIOUS_VAULT = "CCS7PRHWIE3DZEV5YA352AUQITRUTF2DBDG776FJX7MOISPDOX7Q7Z7D";

const ERROR_NAMES = {
  1: "AlreadyInitialized", 2: "NotInitialized", 3: "InvalidAmount",
  4: "NoPolicy", 5: "Revoked", 6: "Expired", 7: "PerTxCapExceeded",
  8: "DailyCapExceeded", 9: "MerchantNotAllowed",
  10: "InsufficientBalance", 11: "InvalidPolicy", 12: "TooManyAgents",
  13: "ApprovalRequired", 14: "ApprovalNotRequired",
  15: "OutsideOfficeHours", 16: "CategoryCapExceeded",
  17: "MerchantUncategorized", 18: "PendingNotFound",
  19: "PendingNotPending", 20: "PendingExpired",
  21: "PendingNotExpired", 22: "TooManyPending", 23: "InvalidRequest",
};
const parseError = (text) => {
  const m = String(text).match(/Error\(Contract, #(\d+)\)/);
  return m ? { code: Number(m[1]), name: ERROR_NAMES[Number(m[1])] ?? `#${m[1]}` } : null;
};

const symbolScVal = (s) => StellarSdk.nativeToScVal(s, { type: "symbol" });
const u32ScVal = (n) => StellarSdk.nativeToScVal(n, { type: "u32" });
const u64ScVal = (n) => StellarSdk.nativeToScVal(BigInt(n), { type: "u64" });
const boolScVal = (b) => StellarSdk.nativeToScVal(b, { type: "bool" });
const vecScVal = (items) => StellarSdk.xdr.ScVal.scvVec(items);
// CategoryCap struct = ScMap with symbol keys (sorted: category, daily_cap).
const categoryCapScVal = (category, dailyCapStroops) =>
  StellarSdk.xdr.ScVal.scvMap([
    new StellarSdk.xdr.ScMapEntry({ key: symbolScVal("category"), val: symbolScVal(category) }),
    new StellarSdk.xdr.ScMapEntry({ key: symbolScVal("daily_cap"), val: i128ScVal(dailyCapStroops) }),
  ]);

const owner = loadKeypair("owner");
const agentA = loadKeypair("agent");
const agentB = loadKeypair("agent-b");
const merchant = loadKeypair("merchant");
const expiry = Math.floor(Date.now() / 1000) + 7 * 86_400;
const proof = {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function assert(cond, label) {
  if (!cond) throw new Error(`ASSERT FAILED: ${label}`);
  console.log(`  ok: ${label}`);
}
const assertEq = (got, want, label) =>
  assert(String(got) === String(want), `${label} (got ${got}, want ${want})`);

async function buildTx(keypair, operation) {
  const account = await rpc.getAccount(keypair.publicKey());
  return new StellarSdk.TransactionBuilder(account, {
    fee: "1000000",
    networkPassphrase: NETWORK_PASSPHRASE,
  }).addOperation(operation).setTimeout(120).build();
}
const vaultCall = (vault, method, args) =>
  new StellarSdk.Contract(vault).call(method, ...args);

async function poll(hash) {
  let result = await rpc.getTransaction(hash);
  for (let i = 0; result.status === "NOT_FOUND" && i < 45; i++) {
    await sleep(2000);
    result = await rpc.getTransaction(hash);
  }
  return result;
}

/** Simulate, prepare, sign, submit; returns {hash, retval}. */
async function call(keypair, vault, method, args) {
  const tx = await buildTx(keypair, vaultCall(vault, method, args));
  const sim = await rpc.simulateTransaction(tx);
  if (sim.error) {
    const err = parseError(sim.error);
    throw new Error(`${method} rejected in simulation: ${err ? `${err.name} (#${err.code})` : sim.error}`);
  }
  const prepared = await rpc.prepareTransaction(tx);
  prepared.sign(keypair);
  const sent = await rpc.sendTransaction(prepared);
  if (sent.status === "ERROR") throw new Error(`send ${method}: ${JSON.stringify(sent)}`);
  const result = await poll(sent.hash);
  if (result.status !== "SUCCESS") throw new Error(`${method} tx ${sent.hash} status ${result.status}`);
  return {
    hash: sent.hash,
    retval: result.returnValue ? StellarSdk.scValToNative(result.returnValue) : null,
  };
}

/** Simulate only; returns parsed contract error or null. */
async function simulateError(keypair, vault, method, args) {
  const tx = await buildTx(keypair, vaultCall(vault, method, args));
  const sim = await rpc.simulateTransaction(tx);
  return sim.error ? parseError(sim.error) ?? { name: String(sim.error).slice(0, 200) } : null;
}

async function expectSimError(keypair, vault, method, args, wantName, label) {
  const err = await simulateError(keypair, vault, method, args);
  assert(err && err.name === wantName, `${label}: simulation rejects with ${wantName} (got ${err?.name ?? "success"})`);
  return err;
}

/** Capture footprint/resources from a valid-shaped call, so a later
 *  invalid call with the same storage footprint can be submitted as a
 *  real failed transaction (on-chain rejection proof). */
async function captureFootprint(keypair, vault, method, args) {
  const tx = await buildTx(keypair, vaultCall(vault, method, args));
  const sim = await rpc.simulateTransaction(tx);
  if (sim.error || !sim.transactionData)
    throw new Error(`footprint capture for ${method} failed: ${sim.error}`);
  return { data: sim.transactionData.build(), minResourceFee: Number(sim.minResourceFee ?? 0) };
}

async function submitExpectingFailure(keypair, vault, method, args, footprint, label) {
  const account = await rpc.getAccount(keypair.publicKey());
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: String(100_000 + footprint.minResourceFee),
    networkPassphrase: NETWORK_PASSPHRASE,
    sorobanData: footprint.data,
  }).addOperation(vaultCall(vault, method, args)).setTimeout(120).build();
  tx.sign(keypair);
  const sent = await rpc.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`${label}: send failed ${JSON.stringify(sent)}`);
  const result = await poll(sent.hash);
  assertEq(result.status, "FAILED", `${label}: on-chain tx failed as expected (${sent.hash})`);
  return sent.hash;
}

const payArgs = (agent, amount) => [addrScVal(agent), addrScVal(merchant.publicKey()), i128ScVal(amount)];
const setPolicyV3Args = ({ perTx, daily, threshold, hours, caps }) => [
  addrScVal(agentA.publicKey()),
  i128ScVal(perTx),
  i128ScVal(daily),
  u64ScVal(expiry),
  vecScVal([addrScVal(merchant.publicKey())]),
  i128ScVal(threshold),
  boolScVal(Boolean(hours)),
  u32ScVal(hours ? hours[0] : 0),
  u32ScVal(hours ? hours[1] : 0),
  vecScVal(caps.map(([cat, cap]) => categoryCapScVal(cat, cap))),
];

async function merchantUsdcStroops() {
  const list = await balances(merchant.publicKey());
  const usdcBal = list.find((b) => b.asset.startsWith("USDC:"));
  const [whole, frac = ""] = (usdcBal?.balance ?? "0").split(".");
  return BigInt(whole) * 10_000_000n + BigInt((frac + "0000000").slice(0, 7));
}
const read = (vault, method, args = []) => simulateRead(vault, method, args, owner.publicKey());
const statusOf = (pending) => JSON.stringify(pending?.status ?? null);

// ---- Deploy (or resume) -------------------------------------------------
let deployment;
if (process.env.RESUME === "1" && existsSync(DEPLOYMENT_PATH)) {
  deployment = JSON.parse(readFileSync(DEPLOYMENT_PATH, "utf8"));
  console.log(`RESUME vault v3: ${deployment.vaultContractId}`);
} else {
  const wasm = readFileSync(WASM_PATH);
  const localHash = createHash("sha256").update(wasm).digest("hex");
  console.log(`wasm: ${wasm.length} bytes sha256 ${localHash}`);
  const uploadTx = await buildTx(owner, StellarSdk.Operation.uploadContractWasm({ wasm }));
  const preparedUpload = await rpc.prepareTransaction(uploadTx);
  preparedUpload.sign(owner);
  const sentUpload = await rpc.sendTransaction(preparedUpload);
  if (sentUpload.status === "ERROR") throw new Error(`upload send: ${JSON.stringify(sentUpload)}`);
  const uploadResult = await poll(sentUpload.hash);
  if (uploadResult.status !== "SUCCESS") throw new Error(`upload tx ${sentUpload.hash} ${uploadResult.status}`);
  const wasmHash = Buffer.from(StellarSdk.scValToNative(uploadResult.returnValue)).toString("hex");
  assertEq(wasmHash, localHash, "uploaded wasm hash matches local build");
  console.log("upload tx:", sentUpload.hash);

  const createTx = await buildTx(owner, StellarSdk.Operation.createCustomContract({
    address: StellarSdk.Address.fromString(owner.publicKey()),
    wasmHash: Buffer.from(wasmHash, "hex"),
    constructorArgs: [addrScVal(owner.publicKey()), addrScVal(USDC_CONTRACT)],
  }));
  const preparedCreate = await rpc.prepareTransaction(createTx);
  preparedCreate.sign(owner);
  const sentCreate = await rpc.sendTransaction(preparedCreate);
  if (sentCreate.status === "ERROR") throw new Error(`create send: ${JSON.stringify(sentCreate)}`);
  const createResult = await poll(sentCreate.hash);
  if (createResult.status !== "SUCCESS") throw new Error(`create tx ${sentCreate.hash} ${createResult.status}`);
  const vault = StellarSdk.Address.fromScVal(createResult.returnValue).toString();
  console.log("create tx:", sentCreate.hash);
  console.log("vault v3:", vault);
  deployment = {
    network: "stellar:testnet",
    version: 3,
    vaultContractId: vault,
    wasmHash,
    uploadTx: sentUpload.hash,
    createTx: sentCreate.hash,
    owner: owner.publicKey(),
    agents: { agentA: agentA.publicKey(), agentB: agentB.publicKey() },
    merchant: merchant.publicKey(),
    token: USDC_CONTRACT,
    tokenNote: "v3 demo vault is USDC only; contract is token-generic, EURC vault (deployment-eurc.json) still runs v2 wasm until redeployed",
    previousVault: PREVIOUS_VAULT,
    deployedAt: new Date().toISOString(),
  };
  // Checkpoint before proving, so a crash never loses the vault id.
  writeFileSync(DEPLOYMENT_PATH, JSON.stringify(deployment, null, 2) + "\n");
}
const VAULT = deployment.vaultContractId;
const merchantBefore = await merchantUsdcStroops();
const vaultBefore = BigInt(await read(VAULT, "balance"));
console.log(`merchant USDC before: ${fmtUsdc(merchantBefore)} · vault before: ${fmtUsdc(vaultBefore)}`);

// ---- Demo state -----------------------------------------------------------
proof.deposit = (await call(owner, VAULT, "deposit", [addrScVal(owner.publicKey()), i128ScVal(usdc(5))])).hash;
console.log("deposit 5 USDC tx:", proof.deposit);
proof.setMerchantCategory = (await call(owner, VAULT, "set_merchant_category",
  [addrScVal(merchant.publicKey()), symbolScVal("api")])).hash;
console.log("set_merchant_category merchant->api tx:", proof.setMerchantCategory);
assertEq(await read(VAULT, "get_merchant_category", [addrScVal(merchant.publicKey())]), "api", "merchant category reads back");

const policyA = { perTx: usdc(0.5), daily: usdc(5), threshold: usdc(0.1), hours: null, caps: [["api", usdc(0.6)]] };
proof.setPolicyA = (await call(owner, VAULT, "set_policy_v3", setPolicyV3Args(policyA))).hash;
console.log("set_policy_v3 A (0.50/tx, 5/day, threshold 0.10, api cap 0.60/day) tx:", proof.setPolicyA);
// Agent B via the legacy v2 set_policy signature: proves ABI compat.
proof.setPolicyB = (await call(owner, VAULT, "set_policy", [
  addrScVal(agentB.publicKey()), i128ScVal(usdc(0.25)), i128ScVal(usdc(1)),
  u64ScVal(expiry), vecScVal([addrScVal(merchant.publicKey())]),
])).hash;
console.log("set_policy B legacy v2 signature (0.25/1.00) tx:", proof.setPolicyB);

// ---- 1. Normal pay at/below threshold -------------------------------------
proof.normalPay = (await call(agentA, VAULT, "pay", payArgs(agentA.publicKey(), usdc(0.05)))).hash;
console.log("normal pay A 0.05 tx:", proof.normalPay);
assertEq(await merchantUsdcStroops(), merchantBefore + usdc(0.05), "merchant +0.05 after normal pay");

// ---- 2. Above threshold: request -> owner approve -> paid ------------------
const req1 = await call(agentA, VAULT, "request_payment",
  [...payArgs(agentA.publicKey(), usdc(0.2)), u64ScVal(3600)]);
proof.requestApprove = { requestTx: req1.hash, id: String(req1.retval) };
console.log(`request_payment A 0.20 id=${req1.retval} tx:`, req1.hash);
assertEq(await merchantUsdcStroops(), merchantBefore + usdc(0.05), "merchant unchanged while pending");
const pending1 = await read(VAULT, "get_pending", [u64ScVal(req1.retval)]);
assert(statusOf(pending1).includes("Pending"), `pending ${req1.retval} status Pending (${statusOf(pending1)})`);
proof.requestApprove.approveTx = (await call(owner, VAULT, "approve_payment", [u64ScVal(req1.retval)])).hash;
console.log("approve_payment tx:", proof.requestApprove.approveTx);
assertEq(await merchantUsdcStroops(), merchantBefore + usdc(0.25), "merchant +0.20 after approval");
assert(statusOf(await read(VAULT, "get_pending", [u64ScVal(req1.retval)])).includes("Approved"), "request marked Approved");

// ---- 3. Above threshold: owner reject ---------------------------------------
const req2 = await call(agentA, VAULT, "request_payment",
  [...payArgs(agentA.publicKey(), usdc(0.2)), u64ScVal(3600)]);
proof.requestReject = { requestTx: req2.hash, id: String(req2.retval) };
console.log(`request_payment A 0.20 id=${req2.retval} tx:`, req2.hash);
proof.requestReject.rejectTx = (await call(owner, VAULT, "reject_payment", [u64ScVal(req2.retval)])).hash;
console.log("reject_payment tx:", proof.requestReject.rejectTx);
assertEq(await merchantUsdcStroops(), merchantBefore + usdc(0.25), "merchant unchanged after reject");
proof.requestReject.approveAfterRejectSim = (await expectSimError(owner, VAULT, "approve_payment",
  [u64ScVal(req2.retval)], "PendingNotPending", "approve after reject")).name;

// ---- 4. Above threshold: TTL expire ------------------------------------------
const req3 = await call(agentA, VAULT, "request_payment",
  [...payArgs(agentA.publicKey(), usdc(0.15)), u64ScVal(60)]);
proof.requestExpire = { requestTx: req3.hash, id: String(req3.retval), ttlSecs: 60 };
console.log(`request_payment A 0.15 ttl=60s id=${req3.retval} tx:`, req3.hash);
proof.requestExpire.expireTooEarlySim = (await expectSimError(agentB, VAULT, "expire_payment",
  [u64ScVal(req3.retval)], "PendingNotExpired", "expire before TTL")).name;
console.log("waiting for pending TTL to pass (ledger time)...");
let expiredErr = null;
for (let i = 0; i < 30 && !expiredErr; i++) {
  await sleep(5000);
  const err = await simulateError(owner, VAULT, "approve_payment", [u64ScVal(req3.retval)]);
  if (err?.name === "PendingExpired") expiredErr = err;
}
assert(expiredErr, "approve after TTL rejects with PendingExpired");
proof.requestExpire.approveAfterExpirySim = expiredErr.name;
proof.requestExpire.expireTx = (await call(agentB, VAULT, "expire_payment", [u64ScVal(req3.retval)])).hash;
console.log("expire_payment (by agent B, anyone may) tx:", proof.requestExpire.expireTx);
assert(statusOf(await read(VAULT, "get_pending", [u64ScVal(req3.retval)])).includes("Expired"), "request marked Expired");
assertEq(await merchantUsdcStroops(), merchantBefore + usdc(0.25), "merchant unchanged after expire");

// ---- 5. Office hours: window excluding current UTC hour, then fix ------------
const footprintPay = await captureFootprint(agentA, VAULT, "pay", payArgs(agentA.publicKey(), usdc(0.05)));
const utcHour = new Date().getUTCHours();
const window = [(utcHour + 2) % 24, (utcHour + 3) % 24];
proof.officeHours = { utcHourAtTest: utcHour, windowUtc: window };
proof.officeHours.setPolicyTx = (await call(owner, VAULT, "set_policy_v3",
  setPolicyV3Args({ ...policyA, hours: window }))).hash;
console.log(`set_policy_v3 A office hours ${window[0]}-${window[1]} UTC (now ${utcHour} UTC) tx:`, proof.officeHours.setPolicyTx);
proof.officeHours.simError = (await expectSimError(agentA, VAULT, "pay",
  payArgs(agentA.publicKey(), usdc(0.05)), "OutsideOfficeHours", "pay outside office hours")).name;
proof.officeHours.failedTx = await submitExpectingFailure(agentA, VAULT, "pay",
  payArgs(agentA.publicKey(), usdc(0.05)), footprintPay, "office-hours pay");
proof.officeHours.fixPolicyTx = (await call(owner, VAULT, "set_policy_v3", setPolicyV3Args(policyA))).hash;
proof.officeHours.payAfterFixTx = (await call(agentA, VAULT, "pay", payArgs(agentA.publicKey(), usdc(0.05)))).hash;
console.log("pay after hours fix tx:", proof.officeHours.payAfterFixTx);
assertEq(await merchantUsdcStroops(), merchantBefore + usdc(0.3), "merchant +0.05 after hours fix");

// ---- 6. Category cap ----------------------------------------------------------
const footprintPay2 = await captureFootprint(agentA, VAULT, "pay", payArgs(agentA.publicKey(), usdc(0.05)));
proof.categoryCap = {};
proof.categoryCap.setPolicyTx = (await call(owner, VAULT, "set_policy_v3",
  setPolicyV3Args({ ...policyA, caps: [["api", usdc(0.12)]] }))).hash;
console.log("set_policy_v3 A api cap 0.12/day tx:", proof.categoryCap.setPolicyTx);
proof.categoryCap.payWithinCapTx = (await call(agentA, VAULT, "pay", payArgs(agentA.publicKey(), usdc(0.05)))).hash;
assertEq(await read(VAULT, "get_category_spend", [addrScVal(agentA.publicKey()), symbolScVal("api")]),
  usdc(0.05), "category spend A/api = 0.05");
proof.categoryCap.simError = (await expectSimError(agentA, VAULT, "pay",
  payArgs(agentA.publicKey(), usdc(0.08)), "CategoryCapExceeded", "pay over category cap")).name;
proof.categoryCap.failedTx = await submitExpectingFailure(agentA, VAULT, "pay",
  payArgs(agentA.publicKey(), usdc(0.08)), footprintPay2, "category-cap pay");

// ---- 7. Rogue overspend + direct above-threshold pay ----------------------------
const footprintPay3 = await captureFootprint(agentA, VAULT, "pay", payArgs(agentA.publicKey(), usdc(0.01)));
proof.rogueOverspend = {};
proof.rogueOverspend.simError = (await expectSimError(agentA, VAULT, "pay",
  payArgs(agentA.publicKey(), usdc(0.6)), "PerTxCapExceeded", "rogue pay 0.60 over 0.50 per-tx cap")).name;
proof.rogueOverspend.failedTx = await submitExpectingFailure(agentA, VAULT, "pay",
  payArgs(agentA.publicKey(), usdc(0.6)), footprintPay3, "rogue overspend pay");
proof.directAboveThreshold = {};
proof.directAboveThreshold.simError = (await expectSimError(agentA, VAULT, "pay",
  payArgs(agentA.publicKey(), usdc(0.2)), "ApprovalRequired", "direct pay above 0.10 threshold")).name;
proof.directAboveThreshold.failedTx = await submitExpectingFailure(agentA, VAULT, "pay",
  payArgs(agentA.publicKey(), usdc(0.2)), footprintPay3, "direct above-threshold pay");

// ---- 8. Revoke isolation ---------------------------------------------------------
proof.revokeIsolation = {};
proof.revokeIsolation.payBBeforeTx = (await call(agentB, VAULT, "pay", payArgs(agentB.publicKey(), usdc(0.2)))).hash;
console.log("pay B 0.20 tx:", proof.revokeIsolation.payBBeforeTx);
proof.revokeIsolation.revokeATx = (await call(owner, VAULT, "revoke", [addrScVal(agentA.publicKey())])).hash;
console.log("revoke A tx:", proof.revokeIsolation.revokeATx);
proof.revokeIsolation.payARevokedSim = (await expectSimError(agentA, VAULT, "pay",
  payArgs(agentA.publicKey(), usdc(0.05)), "Revoked", "revoked A pay")).name;
proof.revokeIsolation.payBAfterTx = (await call(agentB, VAULT, "pay", payArgs(agentB.publicKey(), usdc(0.1)))).hash;
console.log("pay B 0.10 after A revoked tx:", proof.revokeIsolation.payBAfterTx);

// ---- Final demo state: A re-enabled with the sensible v3 policy ------------------
const finalPolicyA = { perTx: usdc(0.5), daily: usdc(5), threshold: usdc(0.1), hours: null, caps: [["api", usdc(1)]] };
proof.reenableA = (await call(owner, VAULT, "set_policy_v3", setPolicyV3Args(finalPolicyA))).hash;
console.log("re-enable A final policy tx:", proof.reenableA);

const merchantAfter = await merchantUsdcStroops();
const vaultAfter = BigInt(await read(VAULT, "balance"));
assertEq(merchantAfter - merchantBefore, usdc(0.65), "merchant total +0.65 USDC across proof");
assertEq(vaultAfter - vaultBefore, usdc(5) - usdc(0.65), "vault net +4.35 USDC (deposit 5 - paid 0.65)");
const pendingLeft = await read(VAULT, "get_pending_payments");
const ourIds = [req1.retval, req2.retval, req3.retval].map(String);
assert(!(pendingLeft ?? []).some((p) => ourIds.includes(String(p.id))), "no proof requests left pending");
const allPolicies = await read(VAULT, "get_all_policies");
console.log(`final: vault ${fmtUsdc(vaultAfter)} USDC · merchant ${fmtUsdc(merchantAfter)} USDC · agents ${(allPolicies ?? []).length} · pending ${(pendingLeft ?? []).length}`);

deployment.proof = proof;
deployment.finalState = {
  vaultBalanceStroops: String(vaultAfter),
  merchantUsdcStroops: String(merchantAfter),
  merchantDeltaStroops: String(merchantAfter - merchantBefore),
  agentAPolicy: "perTx 0.50, daily 5.00, approvalThreshold 0.10, officeHours disabled, categoryCaps [{api: 1.00/day}], allowlist [merchant]",
  agentBPolicy: "perTx 0.25, daily 1.00 (legacy set_policy; no threshold/hours/category caps), allowlist [merchant]",
  merchantCategory: "api",
  expiry,
};
deployment.provedAt = new Date().toISOString();
writeFileSync(DEPLOYMENT_PATH, JSON.stringify(deployment, null, 2) + "\n");
console.log("wrote deployment-v3.json");
console.log("PHASE7 CONTRACT PROOF: ALL PASS");
