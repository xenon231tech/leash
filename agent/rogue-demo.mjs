// Leash rogue-agent demo — one command, real testnet transactions:
//
//   npm run demo
//
// One vault, TWO agents with different leashes (amounts chosen so
// reruns never hit a daily cap; set_policy also resets each agent's
// daily counter every run):
//   price 0.05 USDC · expiry +7d
//   agent A: per-tx 0.10 · daily 5.00
//   agent B: per-tx 0.25 · daily 1.00
//   1. Owner tops up vault if needed, sets both policies.
//   2. Agent A buys the paid API via vault -> 200.
//   3. Agent B buys the paid API via vault -> 200 (server names B).
//   4. Agent B pays merchant 0.20 directly — inside B's cap, above
//      A's cap: caps are per-agent, not per-vault.
//   5. Rogue A tries to pay 0.50 in one go -> contract rejects
//      (PerTxCapExceeded). Submitted as a real failed tx when the
//      network accepts it; simulation proof otherwise.
//   6. Owner revokes agent A only.
//   7. A tries to buy again -> rejected (Revoked).
//   8. B buys again -> 200. Revoking A never touched B.
//   9. Owner re-enables A with a fresh policy; A buys -> 200.
//  10. Replay of A's first payment hash -> 402 already redeemed.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { usdc } from "../scripts/lib.mjs";
import { bootstrapDemo } from "./demo-bootstrap.mjs";
import { addrScVal, i128ScVal, getVaultState, fmtUsdc } from "../shared/chain.mjs";
import { createApp } from "../server/app.mjs";
import { ReplayStore } from "../server/replay-store.mjs";
import { LeashClient } from "./leash-client.mjs";
import { callVault, simulateVault, submitExpectingFailure, payArgs, setPolicyArgs } from "./vault.mjs";

// Clean checkout: no local keys -> ephemeral accounts + fresh vault
// are created automatically (see demo-bootstrap.mjs). Maintainer
// checkout: runs against the shared demo vault in deployment.json.
const { vault: VAULT, owner, agentA, agentB, merchant } =
  await bootstrapDemo();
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
const clientA = new LeashClient({ agentKeypair: agentA });
const clientB = new LeashClient({ agentKeypair: agentB });

const expiry = () => Math.floor(Date.now() / 1000) + 7 * 86_400;
const setPolicy = (agent, perTx, daily) =>
  callVault(owner, VAULT, "set_policy",
    setPolicyArgs(agent.publicKey(), usdc(perTx), usdc(daily), expiry(), [merchant.publicKey()]));

try {
  console.log(`Leash multi-agent demo · vault ${VAULT}`);
  console.log(
    `owner    ${owner.publicKey()}\nagent A  ${agentA.publicKey()}\n` +
    `agent B  ${agentB.publicKey()}\nmerchant ${merchant.publicKey()}`,
  );

  step(1, "Owner funds vault (if needed) and sets two policies: A 0.10/5.00, B 0.25/1.00 USDC, +7d");
  let state = await getVaultState(VAULT, owner.publicKey());
  console.log(`    vault balance: ${state.balanceUsdc} USDC · registered agents: ${state.agentCount}`);
  if (BigInt(state.balanceStroops) < usdc(2)) {
    const dep = await callVault(owner, VAULT, "deposit", [addrScVal(owner.publicKey()), i128ScVal(usdc(5))]);
    console.log(`    deposit 5 USDC tx ${dep.hash}\n    ${explorer(dep.hash)}`);
  }
  const polA = await setPolicy(agentA, 0.1, 5);
  console.log(`    set_policy A tx ${polA.hash}\n    ${explorer(polA.hash)}`);
  const polB = await setPolicy(agentB, 0.25, 1);
  console.log(`    set_policy B tx ${polB.hash}\n    ${explorer(polB.hash)}`);

  step(2, "Agent A buys paid API (0.05 USDC) through the vault");
  const buyA1 = await clientA.fetchProtected(`${base}/api/protected`);
  console.log(`    payment tx ${buyA1.paymentTxHash}\n    ${explorer(buyA1.paymentTxHash)}`);
  console.log(`    response ${buyA1.status}: ${JSON.stringify(buyA1.body)}`);
  assert(buyA1.status === 200 && buyA1.body.paidVia === "leash", "A's normal payment succeeds, resource served");
  assert(buyA1.body.agent === agentA.publicKey(), "server identified agent A from the pay event");

  step(3, "Agent B buys the same API (0.05 USDC) through the same vault");
  const buyB1 = await clientB.fetchProtected(`${base}/api/protected`);
  console.log(`    payment tx ${buyB1.paymentTxHash}\n    ${explorer(buyB1.paymentTxHash)}`);
  console.log(`    response ${buyB1.status}: ${JSON.stringify(buyB1.body)}`);
  assert(buyB1.status === 200 && buyB1.body.agent === agentB.publicKey(),
    "B's payment succeeds, server identified agent B");

  step(4, "Agent B pays merchant 0.20 directly (inside B's 0.25 cap, above A's 0.10 cap)");
  const directB = await callVault(agentB, VAULT, "pay",
    payArgs(agentB.publicKey(), merchant.publicKey(), usdc(0.2)));
  console.log(`    pay tx ${directB.hash}\n    ${explorer(directB.hash)}`);
  const aSimErr = await simulateVault(agentA, VAULT, "pay",
    payArgs(agentA.publicKey(), merchant.publicKey(), usdc(0.2)));
  console.log(`    same 0.20 from A would be: ${aSimErr?.name}`);
  assert(aSimErr?.name === "PerTxCapExceeded", "caps are per-agent: 0.20 ok for B, rejected for A");

  step(5, "Rogue agent A tries to pay 0.50 USDC in one payment (cap is 0.10)");
  const rogueArgs = payArgs(agentA.publicKey(), merchant.publicKey(), usdc(0.5));
  const simErr = await simulateVault(agentA, VAULT, "pay", rogueArgs);
  console.log(`    simulation: ${simErr?.name} (code ${simErr?.code})`);
  assert(simErr?.name === "PerTxCapExceeded", "overspend rejected by A's policy");
  const failed = await submitExpectingFailure(
    agentA, VAULT, "pay", rogueArgs,
    payArgs(agentA.publicKey(), merchant.publicKey(), usdc(0.05)),
  );
  if (failed) {
    console.log(`    submitted anyway -> on-chain status ${failed.status}, tx ${failed.hash}\n    ${explorer(failed.hash)}`);
    assert(failed.status === "FAILED", "overspend tx failed on-chain, no funds moved");
  } else {
    console.log("    (network refused the doomed tx pre-inclusion; simulation proof above stands)");
  }

  step(6, "Owner revokes agent A only");
  const rev = await callVault(owner, VAULT, "revoke", [addrScVal(agentA.publicKey())]);
  console.log(`    revoke A tx ${rev.hash}\n    ${explorer(rev.hash)}`);

  step(7, "Revoked agent A tries to buy again");
  let revokedErr = null;
  try {
    await clientA.fetchProtected(`${base}/api/protected`);
  } catch (err) {
    revokedErr = err;
  }
  console.log(`    rejected: ${revokedErr?.contractError?.name ?? revokedErr?.message}`);
  assert(revokedErr?.contractError?.name === "Revoked", "revoked agent A cannot pay");

  step(8, "Agent B buys again — revoking A never touched B");
  const buyB2 = await clientB.fetchProtected(`${base}/api/protected`);
  console.log(`    payment tx ${buyB2.paymentTxHash}\n    ${explorer(buyB2.paymentTxHash)}`);
  assert(buyB2.status === 200 && buyB2.body.agent === agentB.publicKey(),
    "B still pays after A was revoked");

  step(9, "Owner re-enables agent A with a fresh policy; A buys again");
  const polA2 = await setPolicy(agentA, 0.1, 5);
  console.log(`    set_policy A tx ${polA2.hash}\n    ${explorer(polA2.hash)}`);
  const buyA2 = await clientA.fetchProtected(`${base}/api/protected`);
  console.log(`    payment tx ${buyA2.paymentTxHash}\n    ${explorer(buyA2.paymentTxHash)}`);
  assert(buyA2.status === 200, "re-enabled agent A can pay again");

  step(10, "Replay attack: present A's first payment hash again");
  const replay = await fetch(`${base}/api/protected`, {
    headers: { "x-leash-payment": buyA1.paymentTxHash },
  });
  const replayBody = await replay.json();
  console.log(`    response ${replay.status}: ${JSON.stringify(replayBody)}`);
  assert(replay.status === 402 && replayBody.reason === "tx already redeemed", "replay rejected");

  state = await getVaultState(VAULT, owner.publicKey());
  console.log(`\nFinal vault state: balance ${state.balanceUsdc} USDC · ${state.agentCount} agents`);
  for (const { address, policy } of state.agents) {
    const label = address === agentA.publicKey() ? "A" : address === agentB.publicKey() ? "B" : "?";
    console.log(
      `  agent ${label} ${address.slice(0, 6)}…${address.slice(-4)}: ` +
      `per-tx ${fmtUsdc(policy.per_tx_cap)} · spent today ${policy.spentTodayUsdc} / ` +
      `${fmtUsdc(policy.daily_cap)} USDC · status ${policy.status}`,
    );
  }
  console.log("\nDemo complete: one vault, two leashes, every rule held.");
} finally {
  server.close();
}
