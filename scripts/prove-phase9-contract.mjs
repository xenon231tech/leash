// Leash phase 9 contract proof (testnet only): deploy vault v5 and prove
// agent-to-agent payments, scheduled auto top-up (SAC allowance pull),
// policy version history + rollback, team roles (Admin delegation,
// Watcher/Viewer read-only, Admin cannot withdraw), merchant reputation
// gating, and refund requests. All v4 features keep working (unit
// tests + demo state: oracle USD caps, subscription, dead-man config,
// freeze config). MPP remains cancelled and unclaimed.
// Build first: stellar contract build (contracts/leash-vault)
// Run: node scripts/prove-phase9-contract.mjs   (RESUME=1 to reuse;
// note RESUME generates a fresh ephemeral Admin keypair and adds it to
// the team — the Admin secret is never saved, testnet only.)
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import * as StellarSdk from "@stellar/stellar-sdk";
import { loadKeypair, balances, rpc, NETWORK_PASSPHRASE, USDC_CONTRACT, usdc, fmtUsdc } from "./lib.mjs";
import { addrScVal, i128ScVal, simulateRead } from "../shared/chain.mjs";

const WASM_PATH = new URL("../contracts/leash-vault/target/wasm32v1-none/release/leash_vault.wasm", import.meta.url).pathname;
const DEPLOYMENT_PATH = new URL("../deployment-v5.json", import.meta.url);
const PREVIOUS_VAULT = "CD7C5KAMUDWVBZ524IPFFIGQDJNXO4FZLA5LIEFCWILQC7OKIJBCBM7W";
const REFLECTOR_CEX_TESTNET = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";
const ERROR_NAMES = { 7:"PerTxCapExceeded",13:"ApprovalRequired",24:"Frozen",25:"UsdCapExceeded",
  28:"DeadmanNotDue",31:"SubscriptionNotDue",40:"InvalidConfig",41:"Unauthorized",
  42:"RecipientNotAgent",43:"SelfPayment",44:"TopupNotSet",45:"TopupDisabled",
  46:"TopupNotDue",47:"TopupExhausted",48:"PolicyVersionNotFound",49:"RefundNotFound",
  50:"RefundNotPending",51:"LowReputation" };
const parseError = (t) => { const m = String(t).match(/Error\(Contract, #(\d+)\)/); return m ? { code:+m[1], name: ERROR_NAMES[+m[1]] ?? `#${m[1]}` } : null; };
const symbolScVal = (s) => StellarSdk.nativeToScVal(s, { type:"symbol" });
const u32ScVal = (n) => StellarSdk.nativeToScVal(n, { type:"u32" });
const u64ScVal = (n) => StellarSdk.nativeToScVal(BigInt(n), { type:"u64" });
const boolScVal = (b) => StellarSdk.nativeToScVal(b, { type:"bool" });
const vecScVal = (items) => StellarSdk.xdr.ScVal.scvVec(items);
const optionAddrScVal = (a) => a ? addrScVal(a) : StellarSdk.xdr.ScVal.scvVoid();
const bytesNScVal = (buf) => StellarSdk.xdr.ScVal.scvBytes(buf);
// Soroban unit-variant enum encoding: vec[symbol]
const roleScVal = (r) => vecScVal([symbolScVal(r)]);

const owner = loadKeypair("owner"), agentA = loadKeypair("agent"), agentB = loadKeypair("agent-b"), merchant = loadKeypair("merchant");
// Ephemeral Admin (testnet, friendbot-funded, secret never saved).
const admin = StellarSdk.Keypair.random();
const expiry = Math.floor(Date.now()/1000) + 30*86_400;
const nowSec = () => Math.floor(Date.now()/1000);
const proof = {};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
function assert(c, label){ if(!c) throw new Error("ASSERT FAILED: "+label); console.log("  ok:", label); }
const assertEq = (g,w,l) => assert(String(g)===String(w), `${l} (got ${g}, want ${w})`);

async function buildTx(kp, op){ const a = await rpc.getAccount(kp.publicKey());
  return new StellarSdk.TransactionBuilder(a,{fee:"1000000",networkPassphrase:NETWORK_PASSPHRASE}).addOperation(op).setTimeout(120).build(); }
const vaultCall = (v,m,args) => new StellarSdk.Contract(v).call(m,...args);
async function poll(hash){ let r = await rpc.getTransaction(hash);
  for(let i=0;r.status==="NOT_FOUND"&&i<45;i++){ await sleep(2000); r = await rpc.getTransaction(hash);} return r; }
async function call(kp, vault, method, args){
  const tx = await buildTx(kp, vaultCall(vault,method,args));
  const sim = await rpc.simulateTransaction(tx);
  if(sim.error){ const e=parseError(sim.error); throw new Error(`${method} sim rejected: ${e?e.name:sim.error}`); }
  const prepared = await rpc.prepareTransaction(tx); prepared.sign(kp);
  const sent = await rpc.sendTransaction(prepared);
  if(sent.status==="ERROR") throw new Error(`send ${method}: ${JSON.stringify(sent)}`);
  const result = await poll(sent.hash);
  if(result.status!=="SUCCESS") throw new Error(`${method} tx ${sent.hash} ${result.status}`);
  return { hash:sent.hash, retval: result.returnValue ? StellarSdk.scValToNative(result.returnValue) : null };
}
async function simulateError(kp, vault, method, args){
  const tx = await buildTx(kp, vaultCall(vault,method,args));
  const sim = await rpc.simulateTransaction(tx);
  return sim.error ? parseError(sim.error) ?? { name:String(sim.error).slice(0,300) } : null;
}
async function expectSimError(kp,vault,method,args,want,label){
  const e = await simulateError(kp,vault,method,args);
  assert(e && e.name===want, `${label}: sim rejects ${want} (got ${e?.name ?? "success"})`); return e;
}
async function usdcBalance(address){ const list = await balances(address);
  const b = list.find(x=>x.asset.startsWith("USDC:"));
  assert(b, `USDC trustline exists for ${address.slice(0,8)}…`);
  const [w,f=""]=(b.balance??"0").split(".");
  return BigInt(w)*10_000_000n + BigInt((f+"0000000").slice(0,7)); }
const read = (vault,method,args=[]) => simulateRead(vault,method,args,owner.publicKey());
const payArgs = (agent,amount) => [addrScVal(agent),addrScVal(merchant.publicKey()),i128ScVal(amount)];

// Fund ephemeral admin via friendbot (XLM fees only; no USDC needed).
{
  const res = await fetch(`https://friendbot.stellar.org/?addr=${admin.publicKey()}`);
  assert(res.ok, "friendbot funded ephemeral admin");
  for(let i=0;i<30;i++){ try { await rpc.getAccount(admin.publicKey()); break; }
    catch { await sleep(2000); } }
  console.log("admin (ephemeral):", admin.publicKey());
}

// ---- Deploy v5 ----
let deployment;
if(process.env.RESUME==="1" && existsSync(DEPLOYMENT_PATH)){
  deployment = JSON.parse(readFileSync(DEPLOYMENT_PATH,"utf8"));
  console.log("RESUME vault v5:", deployment.vaultContractId);
} else {
  const wasm = readFileSync(WASM_PATH);
  const localHash = createHash("sha256").update(wasm).digest("hex");
  console.log(`wasm ${wasm.length} bytes sha256 ${localHash}`);
  const upTx = await buildTx(owner, StellarSdk.Operation.uploadContractWasm({wasm}));
  const prepUp = await rpc.prepareTransaction(upTx); prepUp.sign(owner);
  const sentUp = await rpc.sendTransaction(prepUp);
  const upRes = await poll(sentUp.hash); assertEq(upRes.status,"SUCCESS","wasm upload");
  const wasmHash = Buffer.from(StellarSdk.scValToNative(upRes.returnValue)).toString("hex");
  assertEq(wasmHash, localHash, "wasm hash matches");
  const createTx = await buildTx(owner, StellarSdk.Operation.createCustomContract({
    address: StellarSdk.Address.fromString(owner.publicKey()),
    wasmHash: Buffer.from(wasmHash,"hex"),
    constructorArgs: [addrScVal(owner.publicKey()), addrScVal(USDC_CONTRACT)] }));
  const prepCreate = await rpc.prepareTransaction(createTx); prepCreate.sign(owner);
  const sentCreate = await rpc.sendTransaction(prepCreate);
  const createRes = await poll(sentCreate.hash); assertEq(createRes.status,"SUCCESS","vault create");
  const vault = StellarSdk.Address.fromScVal(createRes.returnValue).toString();
  console.log("vault v5:", vault);
  deployment = { network:"stellar:testnet", version:5, vaultContractId:vault, wasmHash,
    wasmBytes: wasm.length,
    uploadTx:sentUp.hash, createTx:sentCreate.hash, owner:owner.publicKey(),
    agents:{agentA:agentA.publicKey(),agentB:agentB.publicKey()}, merchant:merchant.publicKey(),
    token:USDC_CONTRACT, oracle:REFLECTOR_CEX_TESTNET, oracleAsset:"USDC",
    previousVault:PREVIOUS_VAULT, deployedAt:new Date().toISOString() };
  writeFileSync(DEPLOYMENT_PATH, JSON.stringify(deployment,null,2)+"\n");
}
const VAULT = deployment.vaultContractId;
assertEq(await read(VAULT,"version"), 5, "vault version() == 5");
const merchantBefore = await usdcBalance(merchant.publicKey());
const agentBBefore = await usdcBalance(agentB.publicKey());

// ---- Demo state: deposit, categories, policies A (v3) + B (legacy) ----
// A allowlists merchant + agentB (agent-to-agent); category cap api=2/day.
// agentB is categorized "agent" (mapped, uncapped) so pay_agent is not
// blocked as uncategorized — category budgets apply to pay_agent too.
proof.deposit = (await call(owner,VAULT,"deposit",[addrScVal(owner.publicKey()),i128ScVal(usdc(5))])).hash;
proof.setMerchantCategory = (await call(owner,VAULT,"set_merchant_category",[addrScVal(merchant.publicKey()),symbolScVal("api")])).hash;
proof.setAgentBCategory = (await call(owner,VAULT,"set_merchant_category",[addrScVal(agentB.publicKey()),symbolScVal("agent")])).hash;
const catCap = StellarSdk.xdr.ScVal.scvMap([
  new StellarSdk.xdr.ScMapEntry({key:symbolScVal("category"),val:symbolScVal("api")}),
  new StellarSdk.xdr.ScMapEntry({key:symbolScVal("daily_cap"),val:i128ScVal(usdc(2))})]);
proof.setPolicyA = (await call(owner,VAULT,"set_policy_v3",[
  addrScVal(agentA.publicKey()),i128ScVal(usdc(0.5)),i128ScVal(usdc(5)),u64ScVal(expiry),
  vecScVal([addrScVal(merchant.publicKey()),addrScVal(agentB.publicKey())]),i128ScVal(usdc(0.1)),boolScVal(false),
  u32ScVal(0),u32ScVal(0),vecScVal([catCap])])).hash;
proof.setPolicyB = (await call(owner,VAULT,"set_policy",[
  addrScVal(agentB.publicKey()),i128ScVal(usdc(0.25)),i128ScVal(usdc(1)),u64ScVal(expiry),
  vecScVal([addrScVal(merchant.publicKey()),addrScVal(agentA.publicKey())])])).hash;
console.log("demo state ready");

// ---- 1. Agent-to-agent payments ----
proof.payAgent = {};
proof.payAgent.aToBTx = (await call(agentA,VAULT,"pay_agent",
  [addrScVal(agentA.publicKey()),addrScVal(agentB.publicKey()),i128ScVal(usdc(0.05))])).hash;
assertEq(await usdcBalance(agentB.publicKey()), agentBBefore + usdc(0.05), "agentB received 0.05 from A via vault");
proof.payAgent.bToATx = (await call(agentB,VAULT,"pay_agent",
  [addrScVal(agentB.publicKey()),addrScVal(agentA.publicKey()),i128ScVal(usdc(0.05))])).hash;
proof.payAgent.selfSim = (await expectSimError(agentA,VAULT,"pay_agent",
  [addrScVal(agentA.publicKey()),addrScVal(agentA.publicKey()),i128ScVal(usdc(0.01))],
  "SelfPayment","pay_agent to self")).name;
proof.payAgent.notAgentSim = (await expectSimError(agentA,VAULT,"pay_agent",
  [addrScVal(agentA.publicKey()),addrScVal(merchant.publicKey()),i128ScVal(usdc(0.01))],
  "RecipientNotAgent","pay_agent to merchant (allowlisted but not an agent)")).name;
proof.payAgent.thresholdSim = (await expectSimError(agentA,VAULT,"pay_agent",
  [addrScVal(agentA.publicKey()),addrScVal(agentB.publicKey()),i128ScVal(usdc(0.2))],
  "ApprovalRequired","pay_agent above approval threshold")).name;
proof.payAgent.perTxSim = (await expectSimError(agentB,VAULT,"pay_agent",
  [addrScVal(agentB.publicKey()),addrScVal(agentA.publicKey()),i128ScVal(usdc(0.3))],
  "PerTxCapExceeded","pay_agent over per-tx cap")).name;
console.log("pay_agent proven");

// ---- 6. Team roles: Admin delegation, Watcher/Viewer read-only ----
proof.roles = { admin: admin.publicKey() };
proof.roles.setAdminTx = (await call(owner,VAULT,"set_role",[addrScVal(admin.publicKey()),roleScVal("Admin")])).hash;
proof.roles.setWatcherTx = (await call(owner,VAULT,"set_role",[addrScVal(merchant.publicKey()),roleScVal("Watcher")])).hash;
proof.roles.setViewerTx = (await call(owner,VAULT,"set_role",[addrScVal(agentB.publicKey()),roleScVal("Viewer")])).hash;
const team = await read(VAULT,"list_team");
assert(JSON.stringify(team).includes(admin.publicKey()), "list_team contains admin");
proof.roles.teamSize = team.length;
// Admin approves an above-threshold pending payment.
const req = await call(agentA,VAULT,"request_payment",
  [addrScVal(agentA.publicKey()),addrScVal(merchant.publicKey()),i128ScVal(usdc(0.2)),u64ScVal(3600)]);
proof.roles.requestTx = req.hash; proof.roles.pendingId = String(req.retval);
proof.roles.adminApproveTx = (await call(admin,VAULT,"approve_payment_as",
  [addrScVal(admin.publicKey()),u64ScVal(req.retval)])).hash;
// Admin revokes + reinstates B via set_policy_as.
proof.roles.adminRevokeTx = (await call(admin,VAULT,"revoke_as",
  [addrScVal(admin.publicKey()),addrScVal(agentB.publicKey())])).hash;
proof.roles.adminSetPolicyTx = (await call(admin,VAULT,"set_policy_as",
  [addrScVal(admin.publicKey()),addrScVal(agentB.publicKey()),i128ScVal(usdc(0.25)),i128ScVal(usdc(1)),
   u64ScVal(expiry),vecScVal([addrScVal(merchant.publicKey()),addrScVal(agentA.publicKey())])])).hash;
// Watcher has no on-chain power.
proof.roles.watcherRevokeSim = (await expectSimError(merchant,VAULT,"revoke_as",
  [addrScVal(merchant.publicKey()),addrScVal(agentB.publicKey())],
  "Unauthorized","watcher revoke_as")).name;
// Admin cannot withdraw: real submission signed only by admin must FAIL
// on-chain (owner auth entry stays unsigned; sim alone would not prove it).
{
  const tx = await buildTx(admin, vaultCall(VAULT,"withdraw",[addrScVal(merchant.publicKey()),i128ScVal(usdc(0.1))]));
  const prepared = await rpc.prepareTransaction(tx);
  prepared.sign(admin);
  const sent = await rpc.sendTransaction(prepared);
  const res = sent.status === "ERROR" ? { status:"FAILED" } : await poll(sent.hash);
  assertEq(res.status, "FAILED", "admin-only withdraw fails on-chain");
  proof.roles.adminWithdrawFailedTx = sent.hash ?? null;
}
console.log("team roles proven");

// ---- 8. Merchant reputation ----
proof.reputation = {};
proof.reputation.setMinTx = (await call(owner,VAULT,"set_min_reputation",[u32ScVal(80)])).hash;
// Unscored merchant allowed even with minimum 80.
proof.reputation.unscoredPayTx = (await call(agentB,VAULT,"pay",payArgs(agentB.publicKey(),usdc(0.01)))).hash;
proof.reputation.setLowTx = (await call(owner,VAULT,"set_merchant_reputation",
  [addrScVal(merchant.publicKey()),u32ScVal(50),boolScVal(false)])).hash;
proof.reputation.lowSim = (await expectSimError(agentB,VAULT,"pay",payArgs(agentB.publicKey(),usdc(0.01)),
  "LowReputation","pay merchant scored 50 < min 80")).name;
proof.reputation.setGoodTx = (await call(owner,VAULT,"set_merchant_reputation",
  [addrScVal(merchant.publicKey()),u32ScVal(90),boolScVal(false)])).hash;
proof.reputation.goodPayTx = (await call(agentB,VAULT,"pay",payArgs(agentB.publicKey(),usdc(0.01)))).hash;
proof.reputation.flagTx = (await call(owner,VAULT,"set_merchant_reputation",
  [addrScVal(merchant.publicKey()),u32ScVal(100),boolScVal(true)])).hash;
proof.reputation.flaggedSim = (await expectSimError(agentB,VAULT,"pay",payArgs(agentB.publicKey(),usdc(0.01)),
  "LowReputation","pay flagged merchant")).name;
// Reputation also gates pay_agent (recipient scored).
proof.reputation.flagAgentBTx = (await call(owner,VAULT,"set_merchant_reputation",
  [addrScVal(agentB.publicKey()),u32ScVal(100),boolScVal(true)])).hash;
proof.reputation.payAgentFlaggedSim = (await expectSimError(agentA,VAULT,"pay_agent",
  [addrScVal(agentA.publicKey()),addrScVal(agentB.publicKey()),i128ScVal(usdc(0.01))],
  "LowReputation","pay_agent to flagged agent")).name;
proof.reputation.clearAgentBTx = (await call(owner,VAULT,"clear_merchant_reputation",[addrScVal(agentB.publicKey())])).hash;
// Final demo reputation: merchant 90 unflagged, minimum 80.
proof.reputation.restoreTx = (await call(owner,VAULT,"set_merchant_reputation",
  [addrScVal(merchant.publicKey()),u32ScVal(90),boolScVal(false)])).hash;
console.log("merchant reputation proven");

// ---- 9. Refund requests ----
proof.refund = {};
proof.refund.payTx = (await call(agentA,VAULT,"pay",payArgs(agentA.publicKey(),usdc(0.05)))).hash;
const refHash = createHash("sha256").update("leash-phase9-refund-1").digest();
const vaultBeforeRefund = BigInt(await read(VAULT,"balance"));
const r1 = await call(agentA,VAULT,"request_refund",
  [addrScVal(agentA.publicKey()),addrScVal(agentA.publicKey()),addrScVal(merchant.publicKey()),
   i128ScVal(usdc(0.05)),bytesNScVal(refHash)]);
proof.refund.requestTx = r1.hash; proof.refund.id = String(r1.retval);
proof.refund.strangerCancelSim = (await expectSimError(admin,VAULT,"cancel_refund",
  [addrScVal(admin.publicKey()),u64ScVal(r1.retval)],"Unauthorized","non-requester cancel_refund")).name;
proof.refund.approveTx = (await call(merchant,VAULT,"approve_refund",[u64ScVal(r1.retval)])).hash;
assertEq(BigInt(await read(VAULT,"balance")), vaultBeforeRefund + usdc(0.05), "refund returned 0.05 to vault");
proof.refund.doubleApproveSim = (await expectSimError(merchant,VAULT,"approve_refund",
  [u64ScVal(r1.retval)],"RefundNotPending","double approve_refund")).name;
const r2 = await call(owner,VAULT,"request_refund",
  [addrScVal(owner.publicKey()),addrScVal(agentA.publicKey()),addrScVal(merchant.publicKey()),
   i128ScVal(usdc(0.01)),bytesNScVal(refHash)]);
proof.refund.request2Tx = r2.hash; proof.refund.id2 = String(r2.retval);
proof.refund.rejectTx = (await call(merchant,VAULT,"reject_refund",[u64ScVal(r2.retval)])).hash;
const r3 = await call(agentA,VAULT,"request_refund",
  [addrScVal(agentA.publicKey()),addrScVal(agentA.publicKey()),addrScVal(merchant.publicKey()),
   i128ScVal(usdc(0.01)),bytesNScVal(refHash)]);
proof.refund.request3Tx = r3.hash; proof.refund.id3 = String(r3.retval);
proof.refund.cancelTx = (await call(agentA,VAULT,"cancel_refund",
  [addrScVal(agentA.publicKey()),u64ScVal(r3.retval)])).hash;
assertEq((await read(VAULT,"get_pending_refunds")).length, 0, "no pending refunds left");
console.log("refund requests proven");

// ---- 2. Scheduled auto top-up (SAC allowance pull) ----
proof.topup = {};
proof.topup.setTx = (await call(owner,VAULT,"set_topup",
  [i128ScVal(usdc(0.5)),u64ScVal(60),u64ScVal(nowSec()),i128ScVal(usdc(1))])).hash;
// Without a SAC allowance, execution must fail (token-level error).
{
  const e = await simulateError(agentB,VAULT,"execute_topup",[]);
  assert(e, "execute_topup without allowance fails sim");
  proof.topup.noAllowanceSim = String(e.name).slice(0,200);
}
// Owner grants the vault a 1.00 USDC SAC allowance (expiration ledger).
{
  const latest = await rpc.getLatestLedger();
  const approve = await call(owner,USDC_CONTRACT,"approve",
    [addrScVal(owner.publicKey()),addrScVal(VAULT),i128ScVal(usdc(1)),u32ScVal(latest.sequence + 100_000)]);
  proof.topup.allowanceTx = approve.hash;
}
const vaultBeforeTopup = BigInt(await read(VAULT,"balance"));
const exec1 = await call(agentB,VAULT,"execute_topup",[]); // anyone may execute
proof.topup.executeTx = exec1.hash; proof.topup.pulled1 = String(exec1.retval);
assertEq(BigInt(await read(VAULT,"balance")), vaultBeforeTopup + usdc(0.5), "topup pulled 0.50 owner->vault");
proof.topup.notDueSim = (await expectSimError(agentB,VAULT,"execute_topup",[],
  "TopupNotDue","second execute_topup before due")).name;
// Reconfigure bigger amount, due now: spent_total (0.50) is preserved,
// final pull is partial (0.50) to land exactly on max_total 1.00.
proof.topup.reconfigureTx = (await call(owner,VAULT,"set_topup",
  [i128ScVal(usdc(0.75)),u64ScVal(60),u64ScVal(nowSec()),i128ScVal(usdc(1))])).hash;
const exec2 = await call(agentB,VAULT,"execute_topup",[]);
proof.topup.execute2Tx = exec2.hash; proof.topup.pulled2 = String(exec2.retval);
assertEq(exec2.retval, usdc(0.5), "partial final topup pull 0.50");
const topupState = await read(VAULT,"get_topup");
assertEq(topupState.spent_total, usdc(1), "topup spent_total == max_total");
assertEq(topupState.enabled, false, "topup auto-disabled at max_total");
proof.topup.disabledSim = (await expectSimError(agentB,VAULT,"execute_topup",[],
  "TopupDisabled","execute_topup after max_total")).name;
proof.topup.cancelTx = (await call(owner,VAULT,"cancel_topup",[])).hash;
console.log("auto top-up proven");

// ---- 5. Policy version history + rollback (Admin rolls back) ----
proof.history = {};
const versionsBefore = await read(VAULT,"get_policy_versions",[addrScVal(agentB.publicKey())]);
assert(versionsBefore.length >= 1, "B has policy snapshots from admin set_policy_as");
proof.history.versionsBefore = versionsBefore.length;
// Owner tightens B: perTx 0.10 (snapshots current 0.25 policy).
proof.history.tightenTx = (await call(owner,VAULT,"set_policy",
  [addrScVal(agentB.publicKey()),i128ScVal(usdc(0.1)),i128ScVal(usdc(0.5)),u64ScVal(expiry),
   vecScVal([addrScVal(merchant.publicKey()),addrScVal(agentA.publicKey())])])).hash;
proof.history.tightPayTx = (await call(agentB,VAULT,"pay",payArgs(agentB.publicKey(),usdc(0.05)))).hash;
proof.history.tightSim = (await expectSimError(agentB,VAULT,"pay",payArgs(agentB.publicKey(),usdc(0.2)),
  "PerTxCapExceeded","B pay 0.20 under tightened 0.10 cap")).name;
const versions = await read(VAULT,"get_policy_versions",[addrScVal(agentB.publicKey())]);
const latestVersion = versions[versions.length-1].version;
proof.history.rollbackVersion = String(latestVersion);
proof.history.rollbackTx = (await call(admin,VAULT,"rollback_policy",
  [addrScVal(admin.publicKey()),addrScVal(agentB.publicKey()),u64ScVal(latestVersion)])).hash;
const bPolicy = await read(VAULT,"get_policy",[addrScVal(agentB.publicKey())]);
assertEq(bPolicy.per_tx_cap, usdc(0.25), "rollback restored perTx 0.25");
assertEq(bPolicy.spent_today, usdc(0.05), "rollback preserved spent_today 0.05 (not snapshot counter)");
proof.history.payAfterRollbackTx = (await call(agentB,VAULT,"pay",payArgs(agentB.publicKey(),usdc(0.2)))).hash;
proof.history.unknownVersionSim = (await expectSimError(owner,VAULT,"rollback_policy",
  [addrScVal(owner.publicKey()),addrScVal(agentB.publicKey()),u64ScVal(999)],
  "PolicyVersionNotFound","rollback unknown version")).name;
console.log("policy history + rollback proven");

// ---- Final demo state (v4 continuity + v5 config) ----
proof.final = {};
proof.final.setOracleTx = (await call(owner,VAULT,"set_oracle",[optionAddrScVal(REFLECTOR_CEX_TESTNET),symbolScVal("USDC")])).hash;
proof.final.setUsdCapsTx = (await call(owner,VAULT,"set_usd_caps",[addrScVal(agentA.publicKey()),i128ScVal(usdc(0.06)),i128ScVal(usdc(5))])).hash;
const sub = await call(owner,VAULT,"create_subscription",
  [addrScVal(agentA.publicKey()),addrScVal(merchant.publicKey()),i128ScVal(usdc(0.05)),u64ScVal(3600),u64ScVal(nowSec()),u64ScVal(expiry)]);
proof.final.subscriptionCreateTx = sub.hash; proof.final.subscriptionId = String(sub.retval);
proof.final.subscriptionExecuteTx = (await call(agentB,VAULT,"execute_subscription",[u64ScVal(sub.retval)])).hash;
proof.final.setFreezeTx = (await call(owner,VAULT,"set_freeze_config",[addrScVal(agentB.publicKey()),u32ScVal(2),u64ScVal(3600),u64ScVal(600)])).hash;
proof.final.unfreezeTx = (await call(owner,VAULT,"unfreeze",[addrScVal(agentB.publicKey())])).hash;
proof.final.setDeadmanTx = (await call(owner,VAULT,"set_deadman",[optionAddrScVal(merchant.publicKey()),u64ScVal(30*86_400)])).hash;
// Daily top-up demo config + fresh allowance so keepers can execute it.
proof.final.setTopupTx = (await call(owner,VAULT,"set_topup",
  [i128ScVal(usdc(0.5)),u64ScVal(86_400),u64ScVal(nowSec()+86_400),i128ScVal(0)])).hash;
{
  const latest = await rpc.getLatestLedger();
  const approve = await call(owner,USDC_CONTRACT,"approve",
    [addrScVal(owner.publicKey()),addrScVal(VAULT),i128ScVal(usdc(5)),u32ScVal(latest.sequence + 500_000)]);
  proof.final.topupAllowanceTx = approve.hash;
}

const merchantAfter = await usdcBalance(merchant.publicKey());
console.log(`merchant delta: ${fmtUsdc(merchantAfter-merchantBefore)} USDC · vault balance: ${fmtUsdc(await read(VAULT,"balance"))}`);
deployment.proof = proof;
deployment.finalState = {
  vaultBalanceStroops: String(await read(VAULT,"balance")),
  agentAPolicy: "perTx 0.50, daily 5.00, threshold 0.10, category api 2.00/day, allowlist merchant+agentB, USD caps $0.06/tx $5/day via Reflector",
  agentBPolicy: "perTx 0.25, daily 1.00, allowlist merchant+agentA, freeze max 2/hour freeze 600s (unfrozen), role Viewer",
  team: `Admin ${admin.publicKey()} (ephemeral proof key, secret not saved), Watcher merchant, Viewer agentB`,
  reputation: "merchant scored 90 unflagged, vault minimum 80 (unscored allowed, flagged blocked)",
  topup: "0.50/day from owner, next due +1d, unlimited max_total, spent_total 1.00 preserved, owner SAC allowance 5.00 granted to vault",
  subscription: "A -> merchant 0.05/hour active",
  deadman: "backup merchant, 30d inactivity",
};
deployment.provedAt = new Date().toISOString();
writeFileSync(DEPLOYMENT_PATH, JSON.stringify(deployment,null,2)+"\n");

// Point deployment.json at v5 (keep EURC note).
const main = JSON.parse(readFileSync(new URL("../deployment.json", import.meta.url),"utf8"));
Object.assign(main, {
  version: 5, vaultContractId: VAULT, wasmHash: deployment.wasmHash,
  uploadTx: deployment.uploadTx, createTx: deployment.createTx,
  owner: deployment.owner, agents: deployment.agents, merchant: deployment.merchant,
  token: deployment.token, oracle: deployment.oracle, oracleAsset: deployment.oracleAsset,
  previousVault: PREVIOUS_VAULT, deployedAt: deployment.deployedAt,
  previousVaultNote: "vault v4 (freeze/USD caps/multisig/deadman/subscriptions/escrow/budget links); v5 adds pay_agent, auto top-up, policy history/rollback, team roles, merchant reputation, refund requests",
  proofFile: "deployment-v5.json",
});
writeFileSync(new URL("../deployment.json", import.meta.url), JSON.stringify(main,null,2)+"\n");
console.log("wrote deployment-v5.json + deployment.json");
console.log("PHASE9 CONTRACT PROOF: ALL PASS");
