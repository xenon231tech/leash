// Leash phase 8 contract proof (testnet only): deploy vault v4 and prove
// auto-freeze, USD caps via Reflector SEP-40 oracle, subscriptions,
// escrow hold/release/refund, one-time budget links, dead-man config,
// plus throwaway-vault proofs for multi-sig co-signer enforcement and
// dead-man trigger (never drain the demo vault).
// Build first: stellar contract build (contracts/leash-vault)
// Run: node scripts/prove-phase8-contract.mjs   (RESUME=1 to reuse)
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import * as StellarSdk from "@stellar/stellar-sdk";
import { loadKeypair, balances, rpc, NETWORK_PASSPHRASE, USDC_CONTRACT, usdc, fmtUsdc } from "./lib.mjs";
import { addrScVal, i128ScVal, simulateRead } from "../shared/chain.mjs";

const WASM_PATH = new URL("../contracts/leash-vault/target/wasm32v1-none/release/leash_vault.wasm", import.meta.url).pathname;
const DEPLOYMENT_PATH = new URL("../deployment-v4.json", import.meta.url);
const PREVIOUS_VAULT = "CAWJ66U4JJI3U4FB5O4RTOTUCA7NRAL74QZWU7Y7LMDACHUPYI5Y6WZR";
const REFLECTOR_CEX_TESTNET = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";
const ERROR_NAMES = { 7:"PerTxCapExceeded",13:"ApprovalRequired",24:"Frozen",25:"UsdCapExceeded",26:"OracleStale",27:"OracleUnavailable",28:"DeadmanNotDue",31:"SubscriptionNotDue",32:"SubscriptionInactive",34:"EscrowNotHeld",37:"BudgetLinkRedeemed",39:"InvalidCode",40:"InvalidConfig" };
const parseError = (t) => { const m = String(t).match(/Error\(Contract, #(\d+)\)/); return m ? { code:+m[1], name: ERROR_NAMES[+m[1]] ?? `#${m[1]}` } : null; };
const symbolScVal = (s) => StellarSdk.nativeToScVal(s, { type:"symbol" });
const u32ScVal = (n) => StellarSdk.nativeToScVal(n, { type:"u32" });
const u64ScVal = (n) => StellarSdk.nativeToScVal(BigInt(n), { type:"u64" });
const boolScVal = (b) => StellarSdk.nativeToScVal(b, { type:"bool" });
const vecScVal = (items) => StellarSdk.xdr.ScVal.scvVec(items);
const optionAddrScVal = (a) => a ? addrScVal(a) : StellarSdk.xdr.ScVal.scvVoid();
const bytesScVal = (buf) => StellarSdk.xdr.ScVal.scvBytes(buf);
const bytesNScVal = (buf) => StellarSdk.xdr.ScVal.scvBytes(buf);

const owner = loadKeypair("owner"), agentA = loadKeypair("agent"), agentB = loadKeypair("agent-b"), merchant = loadKeypair("merchant");
const expiry = Math.floor(Date.now()/1000) + 30*86_400;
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
async function merchantUsdc(){ const list = await balances(merchant.publicKey());
  const b = list.find(x=>x.asset.startsWith("USDC:")); const [w,f=""]=(b?.balance??"0").split(".");
  return BigInt(w)*10_000_000n + BigInt((f+"0000000").slice(0,7)); }
const read = (vault,method,args=[]) => simulateRead(vault,method,args,owner.publicKey());
const payArgs = (agent,amount) => [addrScVal(agent),addrScVal(merchant.publicKey()),i128ScVal(amount)];

// ---- Deploy v4 ----
let deployment;
if(process.env.RESUME==="1" && existsSync(DEPLOYMENT_PATH)){
  deployment = JSON.parse(readFileSync(DEPLOYMENT_PATH,"utf8"));
  console.log("RESUME vault v4:", deployment.vaultContractId);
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
  console.log("vault v4:", vault);
  deployment = { network:"stellar:testnet", version:4, vaultContractId:vault, wasmHash,
    uploadTx:sentUp.hash, createTx:sentCreate.hash, owner:owner.publicKey(),
    agents:{agentA:agentA.publicKey(),agentB:agentB.publicKey()}, merchant:merchant.publicKey(),
    token:USDC_CONTRACT, oracle:REFLECTOR_CEX_TESTNET, oracleAsset:"USDC",
    previousVault:PREVIOUS_VAULT, deployedAt:new Date().toISOString() };
  writeFileSync(DEPLOYMENT_PATH, JSON.stringify(deployment,null,2)+"\n");
}
const VAULT = deployment.vaultContractId;
const merchantBefore = await merchantUsdc();

// ---- Demo state: deposit, category, policies A (v3) + B (legacy) ----
proof.deposit = (await call(owner,VAULT,"deposit",[addrScVal(owner.publicKey()),i128ScVal(usdc(10))])).hash;
proof.setMerchantCategory = (await call(owner,VAULT,"set_merchant_category",[addrScVal(merchant.publicKey()),symbolScVal("api")])).hash;
const catCap = StellarSdk.xdr.ScVal.scvMap([
  new StellarSdk.xdr.ScMapEntry({key:symbolScVal("category"),val:symbolScVal("api")}),
  new StellarSdk.xdr.ScMapEntry({key:symbolScVal("daily_cap"),val:i128ScVal(usdc(2))})]);
proof.setPolicyA = (await call(owner,VAULT,"set_policy_v3",[
  addrScVal(agentA.publicKey()),i128ScVal(usdc(0.5)),i128ScVal(usdc(5)),u64ScVal(expiry),
  vecScVal([addrScVal(merchant.publicKey())]),i128ScVal(usdc(0.1)),boolScVal(false),
  u32ScVal(0),u32ScVal(0),vecScVal([catCap])])).hash;
proof.setPolicyB = (await call(owner,VAULT,"set_policy",[
  addrScVal(agentB.publicKey()),i128ScVal(usdc(0.25)),i128ScVal(usdc(1)),u64ScVal(expiry),
  vecScVal([addrScVal(merchant.publicKey())])])).hash;
await call(owner,VAULT,"unfreeze",[addrScVal(agentB.publicKey())]);
console.log("demo state ready");

// ---- Oracle USD caps (Reflector testnet, Other USDC ~ $1) ----
proof.oracle = {};
proof.oracle.setOracleTx = (await call(owner,VAULT,"set_oracle",[optionAddrScVal(REFLECTOR_CEX_TESTNET),symbolScVal("USDC")])).hash;
// Per-tx USD cap $0.06: a 0.10 USDC pay (~$0.10) must reject; 0.05 passes.
proof.oracle.setUsdCapsTx = (await call(owner,VAULT,"set_usd_caps",[addrScVal(agentA.publicKey()),i128ScVal(usdc(0.06)),i128ScVal(usdc(5))])).hash;
proof.oracle.overUsdCapSim = (await expectSimError(agentA,VAULT,"pay",payArgs(agentA.publicKey(),usdc(0.1)),"UsdCapExceeded","A pay 0.10 over $0.06 USD cap (at threshold, direct pay)")).name;
// Use agent B (no threshold) for clean USD-cap proof:
proof.oracle.setUsdCapsBTx = (await call(owner,VAULT,"set_usd_caps",[addrScVal(agentB.publicKey()),i128ScVal(usdc(0.06)),i128ScVal(usdc(5))])).hash;
proof.oracle.overUsdCapBSim = (await expectSimError(agentB,VAULT,"pay",payArgs(agentB.publicKey(),usdc(0.1)),"UsdCapExceeded","B pay 0.10 over $0.06 USD cap")).name;
proof.oracle.payWithinUsdCapTx = (await call(agentB,VAULT,"pay",payArgs(agentB.publicKey(),usdc(0.05)))).hash;
console.log("oracle USD caps proven");
// Relax B USD cap for later steps; keep A cap as demo state.
proof.oracle.relaxBTx = (await call(owner,VAULT,"set_usd_caps",[addrScVal(agentB.publicKey()),i128ScVal(0),i128ScVal(0)])).hash;

// ---- Auto-freeze velocity (agent B: max 2 pays / hour) ----
proof.freeze = {};
proof.freeze.resetTx = (await call(owner,VAULT,"unfreeze",[addrScVal(agentB.publicKey())])).hash;
proof.freeze.setConfigTx = (await call(owner,VAULT,"set_freeze_config",[addrScVal(agentB.publicKey()),u32ScVal(2),u64ScVal(3600),u64ScVal(600)])).hash;
// B already paid once (oracle step) before config existed; pay twice more:
proof.freeze.pay1Tx = (await call(agentB,VAULT,"pay",payArgs(agentB.publicKey(),usdc(0.01)))).hash;
proof.freeze.pay2Tx = (await call(agentB,VAULT,"pay",payArgs(agentB.publicKey(),usdc(0.01)))).hash;
const merchantBeforeFreeze = await merchantUsdc();
proof.freeze.tripTx = (await call(agentB,VAULT,"pay",payArgs(agentB.publicKey(),usdc(0.01)))).hash;
assertEq(await merchantUsdc(), merchantBeforeFreeze, "freeze-trip pay moved no funds");
const freezeState = await read(VAULT,"get_freeze_state",[addrScVal(agentB.publicKey())]);
assert(Number(freezeState.frozen_until) > Math.floor(Date.now()/1000), "B frozen_until in future");
proof.freeze.frozenUntil = Number(freezeState.frozen_until);
proof.freeze.frozenSim = (await expectSimError(agentB,VAULT,"pay",payArgs(agentB.publicKey(),usdc(0.01)),"Frozen","frozen B pay")).name;
proof.freeze.unfreezeTx = (await call(owner,VAULT,"unfreeze",[addrScVal(agentB.publicKey())])).hash;
proof.freeze.payAfterUnfreezeTx = (await call(agentB,VAULT,"pay",payArgs(agentB.publicKey(),usdc(0.01)))).hash;
console.log("auto-freeze proven");

// ---- Subscription (agent A, 0.05 every hour, first due now) ----
proof.subscription = {};
const now = Math.floor(Date.now()/1000);
const sub = await call(owner,VAULT,"create_subscription",[addrScVal(agentA.publicKey()),addrScVal(merchant.publicKey()),i128ScVal(usdc(0.05)),u64ScVal(3600),u64ScVal(now),u64ScVal(expiry)]);
proof.subscription.createTx = sub.hash; proof.subscription.id = String(sub.retval);
proof.subscription.executeTx = (await call(agentB,VAULT,"execute_subscription",[u64ScVal(sub.retval)])).hash;
proof.subscription.notDueSim = (await expectSimError(agentB,VAULT,"execute_subscription",[u64ScVal(sub.retval)],"SubscriptionNotDue","subscription second execute")).name;
console.log("subscription proven, id", sub.retval);

// ---- Escrow hold/release + hold/refund (agent A) ----
proof.escrow = {};
const esc1 = await call(agentA,VAULT,"escrow_hold",[addrScVal(agentA.publicKey()),addrScVal(merchant.publicKey()),i128ScVal(usdc(0.05)),u64ScVal(now+600),u64ScVal(now+3600)]);
proof.escrow.holdTx = esc1.hash; proof.escrow.id = String(esc1.retval);
assertEq(await read(VAULT,"escrow_reserved"), usdc(0.05), "escrow reserved 0.05");
proof.escrow.releaseTx = (await call(owner,VAULT,"escrow_release",[u64ScVal(esc1.retval)])).hash;
assertEq(await read(VAULT,"escrow_reserved"), 0, "escrow reserved back to 0");
const esc2 = await call(agentA,VAULT,"escrow_hold",[addrScVal(agentA.publicKey()),addrScVal(merchant.publicKey()),i128ScVal(usdc(0.05)),u64ScVal(now+600),u64ScVal(now+3600)]);
proof.escrow.hold2Tx = esc2.hash; proof.escrow.id2 = String(esc2.retval);
proof.escrow.refundTx = (await call(owner,VAULT,"escrow_refund",[u64ScVal(esc2.retval)])).hash;
console.log("escrow proven");

// ---- One-time budget link (agent A, 0.05) ----
proof.budgetLink = {};
const secret = Buffer.from("leash-demo-link-secret-1");
const codeHash = createHash("sha256").update(secret).digest();
const link = await call(owner,VAULT,"create_budget_link",[addrScVal(agentA.publicKey()),addrScVal(merchant.publicKey()),i128ScVal(usdc(0.05)),u64ScVal(now+3600),bytesNScVal(codeHash)]);
proof.budgetLink.createTx = link.hash; proof.budgetLink.id = String(link.retval);
proof.budgetLink.wrongCodeSim = (await expectSimError(agentB,VAULT,"redeem_budget_link",[u64ScVal(link.retval),bytesScVal(Buffer.from("wrong"))],"InvalidCode","budget link wrong code")).name;
proof.budgetLink.redeemTx = (await call(agentB,VAULT,"redeem_budget_link",[u64ScVal(link.retval),bytesScVal(secret)])).hash;
proof.budgetLink.replaySim = (await expectSimError(agentB,VAULT,"redeem_budget_link",[u64ScVal(link.retval),bytesScVal(secret)],"BudgetLinkRedeemed","budget link replay")).name;
console.log("budget link proven");

// ---- Dead-man config on demo (backup = merchant, 30d; NOT triggered) ----
proof.deadman = {};
proof.deadman.setTx = (await call(owner,VAULT,"set_deadman",[optionAddrScVal(merchant.publicKey()),u64ScVal(30*86_400)])).hash;
proof.deadman.notDueSim = (await expectSimError(agentB,VAULT,"trigger_deadman",[],"DeadmanNotDue","deadman early trigger")).name;
proof.deadman.heartbeatTx = (await call(owner,VAULT,"heartbeat",[])).hash;

// ---- Throwaway vault: multi-sig enforcement + dead-man trigger ----
proof.throwaway = {};
{
  const createTx = await buildTx(owner, StellarSdk.Operation.createCustomContract({
    address: StellarSdk.Address.fromString(owner.publicKey()),
    wasmHash: Buffer.from(deployment.wasmHash,"hex"),
    constructorArgs: [addrScVal(owner.publicKey()), addrScVal(USDC_CONTRACT)] }));
  const prep = await rpc.prepareTransaction(createTx); prep.sign(owner);
  const sent = await rpc.sendTransaction(prep);
  const res = await poll(sent.hash); assertEq(res.status,"SUCCESS","throwaway create");
  const tv = StellarSdk.Address.fromScVal(res.returnValue).toString();
  proof.throwaway.vault = tv; proof.throwaway.createTx = sent.hash;
  proof.throwaway.depositTx = (await call(owner,tv,"deposit",[addrScVal(owner.publicKey()),i128ScVal(usdc(0.2))])).hash;
  // Multi-sig: agentB as co-signer; owner-only withdraw must fail sim (auth).
  proof.throwaway.setMultisigTx = (await call(owner,tv,"set_multisig",[vecScVal([addrScVal(agentB.publicKey())]),u32ScVal(1)])).hash;
  // Simulation records auth entries without enforcing signatures, so
  // prove enforcement with a real owner-only-signed submission: the
  // co-signer auth entry stays unsigned and the tx must FAIL on-chain.
  const msTx = await buildTx(owner, vaultCall(tv,"withdraw",[addrScVal(owner.publicKey()),i128ScVal(usdc(0.1))]));
  const msPrepared = await rpc.prepareTransaction(msTx);
  msPrepared.sign(owner); // co-signer agentB deliberately does NOT sign
  const msSent = await rpc.sendTransaction(msPrepared);
  const msRes = msSent.status === "ERROR" ? { status: "FAILED" } : await poll(msSent.hash);
  assertEq(msRes.status, "FAILED", "owner-only withdraw fails on-chain without co-signer");
  proof.throwaway.ownerOnlyWithdrawFailedTx = msSent.hash ?? null;
  console.log("multisig enforcement proven (failed tx):", msSent.hash);
  // Dead-man on throwaway: multisig blocks set_deadman owner-only too,
  // so prove dead-man trigger on a second throwaway without multisig.
  const create2 = await buildTx(owner, StellarSdk.Operation.createCustomContract({
    address: StellarSdk.Address.fromString(owner.publicKey()),
    wasmHash: Buffer.from(deployment.wasmHash,"hex"),
    constructorArgs: [addrScVal(owner.publicKey()), addrScVal(USDC_CONTRACT)] }));
  const prep2 = await rpc.prepareTransaction(create2); prep2.sign(owner);
  const sent2 = await rpc.sendTransaction(prep2);
  const res2 = await poll(sent2.hash); assertEq(res2.status,"SUCCESS","deadman throwaway create");
  const dv = StellarSdk.Address.fromScVal(res2.returnValue).toString();
  proof.throwaway.deadmanVault = dv;
  proof.throwaway.deadmanDepositTx = (await call(owner,dv,"deposit",[addrScVal(owner.publicKey()),i128ScVal(usdc(0.1))])).hash;
  proof.throwaway.setDeadmanTx = (await call(owner,dv,"set_deadman",[optionAddrScVal(merchant.publicKey()),u64ScVal(60)])).hash;
  console.log("waiting 65s for dead-man inactivity window...");
  await sleep(65_000);
  const merchantBeforeDm = await merchantUsdc();
  proof.throwaway.triggerDeadmanTx = (await call(agentB,dv,"trigger_deadman",[])).hash;
  assertEq(await merchantUsdc(), merchantBeforeDm + usdc(0.1), "deadman sent 0.1 to backup");
  console.log("dead-man trigger proven");
}

const merchantAfter = await merchantUsdc();
console.log(`merchant delta: ${fmtUsdc(merchantAfter-merchantBefore)} USDC · vault balance: ${fmtUsdc(await read(VAULT,"balance"))}`);
deployment.proof = proof;
deployment.finalState = {
  vaultBalanceStroops: String(await read(VAULT,"balance")),
  agentAPolicy: "perTx 0.50, daily 5.00, threshold 0.10, category api 2.00/day, USD caps $0.06/tx $5/day via Reflector",
  agentBPolicy: "perTx 0.25, daily 1.00, freeze max 2/hour freeze 600s (currently unfrozen)",
  subscription: "A -> merchant 0.05/hour active",
  deadman: "backup merchant, 30d inactivity",
};
deployment.provedAt = new Date().toISOString();
writeFileSync(DEPLOYMENT_PATH, JSON.stringify(deployment,null,2)+"\n");
console.log("wrote deployment-v4.json");
console.log("PHASE8 CONTRACT PROOF: ALL PASS");
