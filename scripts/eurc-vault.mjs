// Second-asset proof: EURC vault instance on Stellar testnet.
//
// The Leash vault contract is token-generic (SEP-41 token address is a
// constructor arg), so a second asset is a second vault instance — no
// contract change. This script:
//   1. adds EURC trustlines for owner + merchant (agent never holds funds)
//   2. acquires testnet EURC for the owner WITHOUT a captcha faucet:
//      XLM -> USDC -> EURC path payment through the testnet USDC/EURC
//      liquidity pool. NOTE: that pool is nearly empty (0.0044109 EURC
//      total reserves when checked 2026-12-13), so only micro amounts
//      are obtainable this way (~0.002 EURC for 8,000 free testnet XLM).
//      Amounts below are sized to that reality and disclosed as such.
//      For normal amounts use the Circle faucet (captcha, manual):
//      https://faucet.circle.com/ -> Stellar Testnet -> EURC.
//   3. deploys an EURC vault instance (same wasm hash as the USDC vault)
//   4. owner deposits, sets agent A policy, agent A pays merchant in EURC
//      under policy; an over-cap attempt is rejected in simulation.
// Writes deployment-eurc.json with all tx hashes. Testnet only.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import * as StellarSdk from "@stellar/stellar-sdk";
import { loadKeypair, submitClassic, balances, rpc, NETWORK_PASSPHRASE } from "./lib.mjs";
import { addrScVal, i128ScVal, simulateRead } from "../shared/chain.mjs";
import { callVault, simulateVault, payArgs, setPolicyArgs } from "../agent/vault.mjs";

export const EURC_ISSUER = "GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO";
export const EURC_ASSET = new StellarSdk.Asset("EURC", EURC_ISSUER);
export const EURC_CONTRACT = EURC_ASSET.contractId(NETWORK_PASSPHRASE);
// CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ

const owner = loadKeypair("owner");
const agent = loadKeypair("agent");
const merchant = loadKeypair("merchant");
const explorer = (h) => `https://stellar.expert/explorer/testnet/tx/${h}`;
const out = { network: "stellar:testnet", asset: `EURC:${EURC_ISSUER}`, token: EURC_CONTRACT };
const recordPath = new URL("../deployment-eurc.json", import.meta.url);
const prior = existsSync(recordPath) ? JSON.parse(readFileSync(recordPath, "utf8")) : {};

async function ensureTrustline(kp, label) {
  const bals = await balances(kp.publicKey());
  if (bals.some((b) => b.asset === `EURC:${EURC_ISSUER}`)) {
    console.log(`${label}: EURC trustline present`);
    return null;
  }
  const hash = await submitClassic(kp, (b) =>
    b.addOperation(StellarSdk.Operation.changeTrust({ asset: EURC_ASSET })),
  );
  console.log(`${label}: EURC trustline tx ${hash}\n  ${explorer(hash)}`);
  return hash;
}

out.ownerTrustlineTx = prior.ownerTrustlineTx ?? (await ensureTrustline(owner, "owner"));
out.merchantTrustlineTx =
  prior.merchantTrustlineTx ?? (await ensureTrustline(merchant, "merchant"));

// Acquire EURC via path payment if owner balance is below deposit need.
const eurcBalance = async (addr) =>
  BigInt(await simulateRead(EURC_CONTRACT, "balance", [addrScVal(addr)], owner.publicKey()));
let ownerEurc = await eurcBalance(owner.publicKey());
console.log(`owner EURC balance: ${ownerEurc} stroops`);
if (ownerEurc < 12_000n && !prior.acquireTx) {
  const hash = await submitClassic(owner, (b) =>
    b.addOperation(
      StellarSdk.Operation.pathPaymentStrictSend({
        sendAsset: StellarSdk.Asset.native(),
        sendAmount: "8000",
        destination: owner.publicKey(),
        destAsset: EURC_ASSET,
        destMin: "0.0012",
        path: [new StellarSdk.Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5")],
      }),
    ),
  );
  out.acquireTx = hash;
  out.acquireNote =
    "8000 testnet XLM -> EURC via XLM/USDC/EURC path payment (USDC/EURC pool nearly empty; micro amount only)";
  console.log(`acquire EURC tx ${hash}\n  ${explorer(hash)}`);
  ownerEurc = await eurcBalance(owner.publicKey());
  console.log(`owner EURC balance now: ${ownerEurc} stroops`);
} else {
  out.acquireTx = prior.acquireTx ?? null;
  out.acquireNote = prior.acquireNote ?? null;
}
if (ownerEurc < 12_000n && !prior.vaultContractId)
  throw new Error(`owner EURC ${ownerEurc} stroops < 12000 needed; use Circle faucet (captcha)`);

// Deploy EURC vault instance reusing the on-chain v2 wasm hash.
let vaultId = prior.vaultContractId;
if (!vaultId) {
  const { wasmHash } = JSON.parse(
    readFileSync(new URL("../deployment.json", import.meta.url), "utf8"),
  );
  const account = await rpc.getAccount(owner.publicKey());
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: "1000000",
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(
      StellarSdk.Operation.createCustomContract({
        address: StellarSdk.Address.fromString(owner.publicKey()),
        wasmHash: Buffer.from(wasmHash, "hex"),
        constructorArgs: [
          StellarSdk.Address.fromString(owner.publicKey()).toScVal(),
          StellarSdk.Address.fromString(EURC_CONTRACT).toScVal(),
        ],
      }),
    )
    .setTimeout(120)
    .build();
  const prepared = await rpc.prepareTransaction(tx);
  prepared.sign(owner);
  const sent = await rpc.sendTransaction(prepared);
  if (sent.status === "ERROR") throw new Error(JSON.stringify(sent));
  let result = await rpc.getTransaction(sent.hash);
  while (result.status === "NOT_FOUND") {
    await new Promise((r) => setTimeout(r, 2000));
    result = await rpc.getTransaction(sent.hash);
  }
  if (result.status !== "SUCCESS") throw new Error(`create tx ${sent.hash} ${result.status}`);
  vaultId = StellarSdk.Address.fromScVal(result.returnValue).toString();
  out.createTx = sent.hash;
  console.log(`EURC vault ${vaultId} create tx ${sent.hash}\n  ${explorer(sent.hash)}`);
} else {
  out.createTx = prior.createTx;
  console.log(`EURC vault (existing) ${vaultId}`);
}
out.vaultContractId = vaultId;
out.owner = owner.publicKey();
out.agent = agent.publicKey();
out.merchant = merchant.publicKey();

// Deposit 0.0012 EURC (12000 stroops) if vault is empty.
const vaultBal = BigInt(await simulateRead(vaultId, "balance", [], owner.publicKey()));
console.log(`vault EURC balance: ${vaultBal} stroops`);
if (vaultBal < 5_000n) {
  const dep = await callVault(owner, vaultId, "deposit", [
    addrScVal(owner.publicKey()),
    i128ScVal(12_000n),
  ]);
  out.depositTx = dep.hash;
  out.depositStroops = "12000";
  console.log(`deposit 0.0012 EURC tx ${dep.hash}\n  ${explorer(dep.hash)}`);
} else {
  out.depositTx = prior.depositTx ?? null;
  out.depositStroops = prior.depositStroops ?? null;
}

// Policy: per-tx 0.0005 EURC, daily 0.001 EURC, merchant allowlisted, +7d.
const expiry = Math.floor(Date.now() / 1000) + 7 * 86_400;
const pol = await callVault(
  owner,
  vaultId,
  "set_policy",
  setPolicyArgs(agent.publicKey(), 5_000n, 10_000n, expiry, [merchant.publicKey()]),
);
out.policyTx = pol.hash;
out.policy = { perTxStroops: "5000", dailyStroops: "10000", expiry };
console.log(`set_policy tx ${pol.hash}\n  ${explorer(pol.hash)}`);

// Over-cap attempt (0.0006 > per-tx 0.0005) must be rejected.
const overCap = await simulateVault(
  agent, vaultId, "pay", payArgs(agent.publicKey(), merchant.publicKey(), 6_000n),
);
console.log(`over-cap 6000 stroops simulation: ${JSON.stringify(overCap)}`);
if (overCap?.name !== "PerTxCapExceeded")
  throw new Error(`expected PerTxCapExceeded, got ${JSON.stringify(overCap)}`);
out.overCapRejected = "PerTxCapExceeded (simulation)";

// Real EURC pay: 0.0005 EURC agent -> merchant under policy.
const merchantBefore = await eurcBalance(merchant.publicKey());
const pay = await callVault(
  agent, vaultId, "pay", payArgs(agent.publicKey(), merchant.publicKey(), 5_000n),
);
const merchantAfter = await eurcBalance(merchant.publicKey());
console.log(`pay 0.0005 EURC tx ${pay.hash}\n  ${explorer(pay.hash)}`);
console.log(`merchant EURC ${merchantBefore} -> ${merchantAfter} stroops`);
if (merchantAfter - merchantBefore !== 5_000n)
  throw new Error("merchant EURC delta != 5000 stroops");
out.payTx = pay.hash;
out.payStroops = "5000";
out.merchantEurcBeforeStroops = merchantBefore.toString();
out.merchantEurcAfterStroops = merchantAfter.toString();
out.vaultBalanceAfterStroops = (
  await simulateRead(vaultId, "balance", [], owner.publicKey())
).toString();
out.recordedAt = new Date().toISOString();

writeFileSync(recordPath, JSON.stringify(out, null, 2) + "\n");
console.log("wrote deployment-eurc.json");
console.log(JSON.stringify(out, null, 2));
