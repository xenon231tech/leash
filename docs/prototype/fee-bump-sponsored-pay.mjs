#!/usr/bin/env node
// Phase-7 prototype proof: SPONSORED FEES for a Leash agent payment.
// The agent signs the inner vault.pay() transaction; the owner wraps it
// in a fee-bump envelope and pays the network fee. The agent spends
// vault USDC under its on-chain policy and zero XLM on fees.
//
// TESTNET ONLY — hard-guarded below. Uses the existing demo identities
// in ~/.config/stellar-allowance/ (mode 600, never committed).
// Run: node docs/prototype/fee-bump-sponsored-pay.mjs
// Evidence is written to docs/prototype/fee-bump-proof.json.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as StellarSdk from "@stellar/stellar-sdk";
import { NETWORK_PASSPHRASE, RPC_URL, rpc, addrScVal, i128ScVal } from "../../shared/chain.mjs";
import { loadKeypair, balances, horizon } from "../../scripts/lib.mjs";

if (NETWORK_PASSPHRASE !== StellarSdk.Networks.TESTNET)
  throw new Error("refusing: not testnet passphrase");

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const dep = JSON.parse(readFileSync(join(root, "deployment.json"), "utf8"));
if (dep.network !== "stellar:testnet") throw new Error("refusing: deployment is not testnet");

const AMOUNT = 100_000n; // 0.01 USDC — well inside agent A's 0.10 per-tx cap
const agent = loadKeypair("agent");
const sponsor = loadKeypair("owner"); // fee payer; in production a dedicated sponsor account
if (agent.publicKey() !== dep.agents.agentA) throw new Error("agent key != deployment agentA");
if (sponsor.publicKey() !== dep.owner) throw new Error("owner key != deployment owner");
const merchant = dep.merchant;
const vaultId = dep.vaultContractId;

const xlm = async (a) => (await balances(a)).find((b) => b.asset === "XLM")?.balance;
const usdcBal = async (a) =>
  (await balances(a)).find((b) => b.asset.startsWith("USDC:"))?.balance;
const before = {
  agentXlm: await xlm(agent.publicKey()),
  sponsorXlm: await xlm(sponsor.publicKey()),
  merchantUsdc: await usdcBal(merchant),
};

// 1. Agent builds + simulates the inner pay() (nothing submitted yet).
const account = await rpc.getAccount(agent.publicKey());
const inner0 = new StellarSdk.TransactionBuilder(account, {
  fee: StellarSdk.BASE_FEE, // inclusion fee; resource fee added by prepare
  networkPassphrase: NETWORK_PASSPHRASE,
})
  .addOperation(new StellarSdk.Contract(vaultId).call(
    "pay", addrScVal(agent.publicKey()), addrScVal(merchant), i128ScVal(AMOUNT)))
  .setTimeout(120)
  .build();
const sim = await rpc.simulateTransaction(inner0);
if (sim.error) throw new Error(`simulation rejected pay (nothing submitted): ${sim.error}`);

// 2. Prepare (footprint + resource fee + auth entries), agent signs inner.
const inner = await rpc.prepareTransaction(inner0);
inner.sign(agent);
const resourceFee = BigInt(inner.toEnvelope().value.tx.ext.value.resourceFee.toString());
const inclusionFee = BigInt(inner.fee) - resourceFee; // per operation (1 op)

// 3. Sponsor wraps in a fee-bump envelope and signs ONLY the outer envelope.
//    baseFee must be >= inner inclusion fee per op; SDK adds resource fee.
const feeBump = StellarSdk.TransactionBuilder.buildFeeBumpTransaction(
  sponsor.publicKey(),
  inclusionFee.toString(),
  inner,
  NETWORK_PASSPHRASE,
);
feeBump.sign(sponsor);

// 4. Submit the fee-bump envelope; poll to finality.
const sent = await rpc.sendTransaction(feeBump);
if (sent.status === "ERROR") throw new Error(`send failed: ${JSON.stringify(sent)}`);
let result = await rpc.getTransaction(sent.hash);
for (let i = 0; result.status === "NOT_FOUND" && i < 30; i++) {
  await new Promise((r) => setTimeout(r, 2000));
  result = await rpc.getTransaction(sent.hash);
}
if (result.status !== "SUCCESS") throw new Error(`tx ${sent.hash} status ${result.status}`);

// 5. Independent evidence from Horizon: who actually paid the fee.
const htx = await horizon.transactions().transaction(sent.hash).call();
const after = {
  agentXlm: await xlm(agent.publicKey()),
  sponsorXlm: await xlm(sponsor.publicKey()),
  merchantUsdc: await usdcBal(merchant),
};

const proof = {
  network: "stellar:testnet",
  rpc: RPC_URL,
  vaultContractId: vaultId,
  agent: agent.publicKey(),
  sponsorFeePayer: sponsor.publicKey(),
  merchant,
  amountStroops: AMOUNT.toString(),
  amountUsdc: "0.01",
  txHash: sent.hash,
  explorer: `https://stellar.expert/explorer/testnet/tx/${sent.hash}`,
  innerTxFeeStroops: inner.fee,
  innerResourceFeeStroops: resourceFee.toString(),
  feeBumpDeclaredFeeStroops: feeBump.fee,
  horizon: {
    feeAccount: htx.fee_account,
    feeChargedStroops: htx.fee_charged,
    sourceAccount: htx.source_account,
    envelopeType: htx.envelope_xdr ? "fee-bump (see explorer)" : null,
    successful: htx.successful,
    ledger: htx.ledger,
  },
  balancesBefore: before,
  balancesAfter: after,
  agentPaidFee: htx.fee_account === agent.publicKey(),
  recordedAt: new Date().toISOString(),
};
writeFileSync(join(dirname(fileURLToPath(import.meta.url)), "fee-bump-proof.json"),
  JSON.stringify(proof, null, 2) + "\n");
console.log(JSON.stringify(proof, null, 2));
if (proof.agentPaidFee) throw new Error("agent paid the fee — sponsorship did NOT work");
if (htx.fee_account !== sponsor.publicKey()) throw new Error("fee account is not the sponsor");
console.log("\nOK: agent paid 0.01 USDC from the vault; sponsor paid the network fee.");
