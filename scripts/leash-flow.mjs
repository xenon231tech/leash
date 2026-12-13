// End-to-end Leash flow on testnet (multi-agent vault v2):
// owner deposits USDC -> sets policies for agents A and B -> both pay
// the merchant inside their own caps -> A tries to overspend and the
// contract rejects it. For the full API/revoke/replay story run
// `npm run demo` instead.
import { readFileSync } from "node:fs";
import { loadKeypair, balances, usdc } from "./lib.mjs";
import { addrScVal, i128ScVal, getVaultState } from "../shared/chain.mjs";
import { callVault, simulateVault, payArgs, setPolicyArgs } from "../agent/vault.mjs";

const { vaultContractId: VAULT } = JSON.parse(
  readFileSync(new URL("../deployment.json", import.meta.url), "utf8"),
);
const owner = loadKeypair("owner");
const agentA = loadKeypair("agent");
const agentB = loadKeypair("agent-b");
const merchant = loadKeypair("merchant");
const expiry = Math.floor(Date.now() / 1000) + 7 * 86_400;

console.log("vault:", VAULT);
console.log("merchant USDC before:", JSON.stringify(await balances(merchant.publicKey())));

console.log("deposit 5 USDC tx:",
  (await callVault(owner, VAULT, "deposit", [addrScVal(owner.publicKey()), i128ScVal(usdc(5))])).hash);
console.log("set_policy A (0.10/5.00) tx:",
  (await callVault(owner, VAULT, "set_policy",
    setPolicyArgs(agentA.publicKey(), usdc(0.1), usdc(5), expiry, [merchant.publicKey()]))).hash);
console.log("set_policy B (0.25/1.00) tx:",
  (await callVault(owner, VAULT, "set_policy",
    setPolicyArgs(agentB.publicKey(), usdc(0.25), usdc(1), expiry, [merchant.publicKey()]))).hash);

console.log("agent A pay 0.05 USDC tx:",
  (await callVault(agentA, VAULT, "pay", payArgs(agentA.publicKey(), merchant.publicKey(), usdc(0.05)))).hash);
console.log("agent B pay 0.20 USDC tx:",
  (await callVault(agentB, VAULT, "pay", payArgs(agentB.publicKey(), merchant.publicKey(), usdc(0.2)))).hash);

// Rogue A tries 0.50 in one payment: A's per-tx cap is 0.10.
const err = await simulateVault(agentA, VAULT, "pay",
  payArgs(agentA.publicKey(), merchant.publicKey(), usdc(0.5)));
console.log("A overspend simulation:", err ? `${err.name} (code ${err.code})` : "(no error — BUG)");

const state = await getVaultState(VAULT, owner.publicKey());
console.log(`vault balance ${state.balanceUsdc} USDC · ${state.agentCount} agents`);
for (const { address, policy } of state.agents)
  console.log(`  ${address}: spent today ${policy.spentTodayUsdc} / ${policy.dailyCapUsdc} USDC · ${policy.status}`);
console.log("merchant USDC after:", JSON.stringify(await balances(merchant.publicKey())));
