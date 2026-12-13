// End-to-end Leash flow on testnet:
// owner deposits USDC -> sets agent policy -> agent pays merchant ->
// agent tries to overspend and the contract rejects it.
import { readFileSync } from "node:fs";
import * as StellarSdk from "@stellar/stellar-sdk";
import { loadKeypair, rpc, balances, NETWORK_PASSPHRASE, usdc } from "./lib.mjs";

const { vaultContractId: VAULT } = JSON.parse(
  readFileSync(new URL("../deployment.json", import.meta.url), "utf8"),
);
const vault = new StellarSdk.Contract(VAULT);
const owner = loadKeypair("owner");
const agent = loadKeypair("agent");
const merchant = loadKeypair("merchant");

const addr = (kp) => StellarSdk.Address.fromString(kp.publicKey()).toScVal();
const i128 = (n) => StellarSdk.nativeToScVal(n, { type: "i128" });

async function call(keypair, method, args, { simulateOnly = false } = {}) {
  const account = await rpc.getAccount(keypair.publicKey());
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: "1000000",
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(vault.call(method, ...args))
    .setTimeout(120)
    .build();
  if (simulateOnly) {
    const sim = await rpc.simulateTransaction(tx);
    return sim;
  }
  const prepared = await rpc.prepareTransaction(tx);
  prepared.sign(keypair);
  const sent = await rpc.sendTransaction(prepared);
  if (sent.status === "ERROR") throw new Error(JSON.stringify(sent));
  let result = await rpc.getTransaction(sent.hash);
  while (result.status === "NOT_FOUND") {
    await new Promise((r) => setTimeout(r, 2000));
    result = await rpc.getTransaction(sent.hash);
  }
  if (result.status !== "SUCCESS")
    throw new Error(`${method} tx ${sent.hash} status ${result.status}`);
  return sent.hash;
}

console.log("vault:", VAULT);
console.log("merchant USDC before:", JSON.stringify(await balances(merchant.publicKey())));

console.log("deposit 20 USDC tx:", await call(owner, "deposit", [addr(owner), i128(usdc(20))]));

const expiry = BigInt(Math.floor(Date.now() / 1000) + 7 * 86_400);
console.log(
  "set_policy tx:",
  await call(owner, "set_policy", [
    addr(agent),
    i128(usdc(1)), // per-tx cap 1 USDC
    i128(usdc(2)), // daily cap 2 USDC
    StellarSdk.nativeToScVal(expiry, { type: "u64" }),
    StellarSdk.xdr.ScVal.scvVec([addr(merchant)]),
  ]),
);

console.log(
  "agent pay 0.05 USDC tx:",
  await call(agent, "pay", [addr(agent), addr(merchant), i128(usdc(0.05))]),
);

// Rogue agent tries 1.5 USDC in one payment: per-tx cap is 1.
const sim = await call(agent, "pay", [addr(agent), addr(merchant), i128(usdc(1.5))], {
  simulateOnly: true,
});
console.log(
  "overspend simulation error:",
  sim.error ? String(sim.error).slice(0, 300) : "(no error — BUG)",
);

console.log("merchant USDC after:", JSON.stringify(await balances(merchant.publicKey())));
console.log("owner after:", JSON.stringify(await balances(owner.publicKey())));
