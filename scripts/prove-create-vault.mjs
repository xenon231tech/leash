// Prove "Create my vault" end to end on Stellar TESTNET through the
// exact browser owner-core code path (dashboard/owner-core.js):
//   fresh friendbot keypair -> USDC trustline -> demo owner funds it
//   with a small USDC transfer -> create_vault (deploy v3 WASM,
//   owner=fresh wallet, token=testnet USDC) -> deposit -> set_policy_v3
//   -> revoke -> withdraw -> return the USDC to the demo owner.
// The fresh secret is generated in memory and never written anywhere;
// the proof file (deployment-own-vault-proof.json) holds only public
// addresses and tx hashes. Run: node scripts/prove-create-vault.mjs
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as StellarSdk from "@stellar/stellar-sdk";
import {
  loadKeypair, submitClassic, balances, NETWORK_PASSPHRASE, USDC_ASSET,
} from "./lib.mjs";
import { simulateRead } from "../shared/chain.mjs";

createRequire(import.meta.url)("../dashboard/owner-core.js");
const core = globalThis.LeashOwnerCore;

const AGENT = "GDG74QDZXYPBAT67YBKK7VDHYGTEZBSIWDWKWZKTLFT4OZ6G76YBTU2M";
const MERCHANT = "GC5V3LZ2OM4SMLSOPTAQZEOELLB5R4KGR5PUEZ5UUHG43J6XGCE7TYWD";
const FUND_USDC = "0.5";
const DEPOSIT_USDC = "0,25"; // decimal comma, like the browser input

const demoOwner = loadKeypair("owner");
const fresh = StellarSdk.Keypair.random();
const freshAddress = fresh.publicKey();
console.log("fresh owner (secret in memory only):", freshAddress);
console.log("demo owner funding source:", demoOwner.publicKey());

const proof = {
  network: "stellar:testnet",
  note: "Create-my-vault proof via dashboard/owner-core.js (browser code path). Fresh keypair secret was never stored; testnet dust only.",
  freshOwner: freshAddress,
  wasmHash: core.VAULT_WASM_HASH,
  token: core.USDC_CONTRACT,
  agent: AGENT,
  merchant: MERCHANT,
  txs: {},
};
const assert = (cond, label) => {
  if (!cond) throw new Error(`ASSERT FAILED: ${label}`);
  console.log("  ok:", label);
};
const signWith = (keypair) => async (xdr) => {
  const tx = StellarSdk.TransactionBuilder.fromXDR(xdr, NETWORK_PASSPHRASE);
  tx.sign(keypair);
  return tx.toXDR();
};
const run = (action, inputs, extra = {}) => core.executeOwnerAction({
  sdk: StellarSdk, action, inputs,
  walletAddress: freshAddress, ownerAddress: freshAddress,
  sign: signWith(fresh),
  onStatus: (m) => console.log(" ", m),
  ...extra,
});

// 1. Friendbot-fund the fresh account (XLM for fees/reserves).
const fb = await fetch(`https://friendbot.stellar.org?addr=${freshAddress}`);
assert(fb.ok, `friendbot funded fresh account (HTTP ${fb.status})`);

// 2. USDC trustline on the fresh account.
proof.txs.trustline = await submitClassic(fresh, (b) =>
  b.addOperation(StellarSdk.Operation.changeTrust({ asset: USDC_ASSET })));
console.log("trustline tx:", proof.txs.trustline);

// 3. Demo owner transfers a small USDC amount to the fresh wallet.
const ownerUsdc = (await balances(demoOwner.publicKey()))
  .find((b) => b.asset.startsWith("USDC:"));
assert(ownerUsdc && Number(ownerUsdc.balance) >= Number(FUND_USDC),
  `demo owner has >= ${FUND_USDC} testnet USDC (has ${ownerUsdc?.balance})`);
proof.txs.fundTransfer = await submitClassic(demoOwner, (b) =>
  b.addOperation(StellarSdk.Operation.payment({
    destination: freshAddress, asset: USDC_ASSET, amount: FUND_USDC,
  })));
console.log(`fund transfer ${FUND_USDC} USDC tx:`, proof.txs.fundTransfer);

// 4. Create my vault through owner-core (createCustomContract,
//    constructor owner=fresh wallet, token=testnet USDC).
const created = await run("create_vault", {});
assert(created.contractId && /^C[A-Z2-7]{55}$/.test(created.contractId),
  `vault deployed, contract id parsed from tx result: ${created.contractId}`);
proof.vaultContractId = created.contractId;
proof.txs.createVault = created.hash;
console.log("create_vault tx:", created.hash);

const vaultOwner = await simulateRead(created.contractId, "owner", [], freshAddress);
assert(vaultOwner === freshAddress, "on-chain vault owner is the fresh wallet");

// 5. Deposit, 6. set_policy_v3, 7. revoke — all via owner-core,
//    context isDemoVault=false (this is the visitor's own vault).
const deposited = await run("deposit", { amount: DEPOSIT_USDC },
  { vault: created.contractId, context: { isDemoVault: false } });
proof.txs.deposit = deposited.hash;
proof.depositUsdc = "0.25";
console.log("deposit tx:", deposited.hash);
const balanceAfterDeposit = await simulateRead(
  created.contractId, "balance", [], freshAddress);
assert(BigInt(balanceAfterDeposit) === 2_500_000n,
  `vault balance 0.25 USDC after deposit (got ${balanceAfterDeposit} stroops)`);

const policy = await run("set_policy_v3", {
  agent: AGENT, perTxCap: "0,10", dailyCap: "1", allowlist: MERCHANT,
  approvalThreshold: "0,05", hoursEnabled: false,
  categoryCaps: [{ category: "api", cap: "0,50" }], expiryDays: 7,
}, { vault: created.contractId, context: { isDemoVault: false } });
proof.txs.setPolicyV3 = policy.hash;
console.log("set_policy_v3 tx:", policy.hash);

const revoked = await run("revoke", { agent: AGENT },
  { vault: created.contractId, context: { isDemoVault: false } });
proof.txs.revoke = revoked.hash;
console.log("revoke tx:", revoked.hash);

// 8. Withdraw back and return the USDC to the demo owner (the fresh
//    secret is discarded, so leave nothing of value behind).
const withdrawn = await run("withdraw", { amount: DEPOSIT_USDC },
  { vault: created.contractId, context: { isDemoVault: false } });
proof.txs.withdraw = withdrawn.hash;
console.log("withdraw tx:", withdrawn.hash);
proof.txs.returnTransfer = await submitClassic(fresh, (b) =>
  b.addOperation(StellarSdk.Operation.payment({
    destination: demoOwner.publicKey(), asset: USDC_ASSET, amount: FUND_USDC,
  })));
console.log("return transfer tx:", proof.txs.returnTransfer);

proof.provedAt = new Date().toISOString();
writeFileSync(new URL("../deployment-own-vault-proof.json", import.meta.url),
  JSON.stringify(proof, null, 2) + "\n");
console.log("wrote deployment-own-vault-proof.json");
console.log("CREATE-VAULT PROOF: ALL PASS");
