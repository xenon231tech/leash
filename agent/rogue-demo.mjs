// Leash rogue-agent demo — one command, real testnet transactions:
//
//   npm run demo
//
// Sequence (amounts chosen so reruns never hit the daily cap;
// set_policy also resets the daily counter each run):
//   price 0.05 USDC · per-tx cap 0.10 · daily cap 5.00 · expiry +7d
//   1. Owner tops up vault if needed, sets policy for the agent.
//   2. Agent buys the paid API via vault -> 200.
//   3. Rogue agent tries to pay 0.50 in one go -> contract rejects
//      (PerTxCapExceeded). Submitted as a real failed tx when the
//      network accepts it; simulation proof otherwise.
//   4. Owner revokes the agent.
//   5. Agent tries to buy again -> rejected (Revoked).
//   6. Owner re-enables with a fresh policy; agent buys -> 200.
//   7. Replay of the first payment hash -> 402 already redeemed.
import { readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as StellarSdk from "@stellar/stellar-sdk";
import { loadKeypair, usdc } from "../scripts/lib.mjs";
import { addrScVal, i128ScVal, getVaultState, fmtUsdc } from "../shared/chain.mjs";
import { createApp } from "../server/app.mjs";
import { ReplayStore } from "../server/replay-store.mjs";
import { LeashClient } from "./leash-client.mjs";
import { callVault, simulateVault, submitExpectingFailure, payArgs } from "./vault.mjs";

const { vaultContractId: VAULT } = JSON.parse(
  readFileSync(new URL("../deployment.json", import.meta.url), "utf8"),
);
const owner = loadKeypair("owner");
const agent = loadKeypair("agent");
const merchant = loadKeypair("merchant");
const explorer = (h) => `https://stellar.expert/explorer/testnet/tx/${h}`;
const step = (n, msg) => console.log(`\n[${n}] ${msg}`);
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  console.log(`    ✓ ${msg}`);
}

// Merchant API in-process on an ephemeral port, fresh replay store.
const replayFile = join(mkdtempSync(join(tmpdir(), "leash-demo-")), "redeemed.json");
const { app } = createApp({
  merchant: merchant.publicKey(),
  vault: VAULT,
  price: "0.05",
  replayStore: new ReplayStore(replayFile),
});
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
const client = new LeashClient({ agentKeypair: agent });

try {
  console.log(`Leash rogue-agent demo · vault ${VAULT}`);
  console.log(`owner ${owner.publicKey()}\nagent ${agent.publicKey()}\nmerchant ${merchant.publicKey()}`);

  step(1, "Owner funds vault (if needed) and sets policy: per-tx 0.10, daily 5.00 USDC, +7d");
  let state = await getVaultState(VAULT, agent.publicKey(), owner.publicKey());
  console.log(`    vault balance: ${state.balanceUsdc} USDC`);
  if (BigInt(state.balanceStroops) < usdc(2)) {
    const dep = await callVault(owner, VAULT, "deposit", [addrScVal(owner.publicKey()), i128ScVal(usdc(5))]);
    console.log(`    deposit 5 USDC tx ${dep.hash}\n    ${explorer(dep.hash)}`);
  }
  const expiry = BigInt(Math.floor(Date.now() / 1000) + 7 * 86_400);
  const setPolicy = () =>
    callVault(owner, VAULT, "set_policy", [
      addrScVal(agent.publicKey()),
      i128ScVal(usdc(0.1)),
      i128ScVal(usdc(5)),
      StellarSdk.nativeToScVal(expiry, { type: "u64" }),
      StellarSdk.xdr.ScVal.scvVec([addrScVal(merchant.publicKey())]),
    ]);
  const pol = await setPolicy();
  console.log(`    set_policy tx ${pol.hash}\n    ${explorer(pol.hash)}`);

  step(2, "Agent buys paid API (0.05 USDC) through the vault");
  const buy1 = await client.fetchProtected(`${base}/api/protected`);
  console.log(`    payment tx ${buy1.paymentTxHash}\n    ${explorer(buy1.paymentTxHash)}`);
  console.log(`    response ${buy1.status}: ${JSON.stringify(buy1.body)}`);
  assert(buy1.status === 200 && buy1.body.paidVia === "leash", "normal payment succeeds, resource served");

  step(3, "Rogue agent tries to pay 0.50 USDC in one payment (cap is 0.10)");
  const rogueArgs = payArgs(agent.publicKey(), merchant.publicKey(), usdc(0.5));
  const simErr = await simulateVault(agent, VAULT, "pay", rogueArgs);
  console.log(`    simulation: ${simErr?.name} (code ${simErr?.code})`);
  assert(simErr?.name === "PerTxCapExceeded", "overspend rejected by contract policy");
  const failed = await submitExpectingFailure(
    agent, VAULT, "pay", rogueArgs,
    payArgs(agent.publicKey(), merchant.publicKey(), usdc(0.05)),
  );
  if (failed) {
    console.log(`    submitted anyway -> on-chain status ${failed.status}, tx ${failed.hash}\n    ${explorer(failed.hash)}`);
    assert(failed.status === "FAILED", "overspend tx failed on-chain, no funds moved");
  } else {
    console.log("    (network refused the doomed tx pre-inclusion; simulation proof above stands)");
  }

  step(4, "Owner revokes the agent");
  const rev = await callVault(owner, VAULT, "revoke", [addrScVal(agent.publicKey())]);
  console.log(`    revoke tx ${rev.hash}\n    ${explorer(rev.hash)}`);

  step(5, "Revoked agent tries to buy again");
  let revokedErr = null;
  try {
    await client.fetchProtected(`${base}/api/protected`);
  } catch (err) {
    revokedErr = err;
  }
  console.log(`    rejected: ${revokedErr?.contractError?.name ?? revokedErr?.message}`);
  assert(revokedErr?.contractError?.name === "Revoked", "revoked agent cannot pay");

  step(6, "Owner re-enables agent with a fresh policy; agent buys again");
  const pol2 = await setPolicy();
  console.log(`    set_policy tx ${pol2.hash}\n    ${explorer(pol2.hash)}`);
  const buy2 = await client.fetchProtected(`${base}/api/protected`);
  console.log(`    payment tx ${buy2.paymentTxHash}\n    ${explorer(buy2.paymentTxHash)}`);
  assert(buy2.status === 200, "re-enabled agent can pay again");

  step(7, "Replay attack: present the first payment hash again");
  const replay = await fetch(`${base}/api/protected`, {
    headers: { "x-leash-payment": buy1.paymentTxHash },
  });
  const replayBody = await replay.json();
  console.log(`    response ${replay.status}: ${JSON.stringify(replayBody)}`);
  assert(replay.status === 402 && replayBody.reason === "tx already redeemed", "replay rejected");

  state = await getVaultState(VAULT, agent.publicKey(), owner.publicKey());
  console.log(
    `\nFinal vault state: balance ${state.balanceUsdc} USDC, ` +
    `spent today ${fmtUsdc(state.policy.spent_today)} / ${fmtUsdc(state.policy.daily_cap)} USDC, ` +
    `revoked=${state.policy.revoked}`,
  );
  console.log("\nDemo complete: every step behaved as the policy dictates.");
} finally {
  server.close();
}
