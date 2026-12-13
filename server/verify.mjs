// Strict verification of a Leash vault payment presented as proof.
//
// A proof is accepted only if ALL of these hold:
//  - hash is 64-char lowercase hex and was never redeemed (replay store)
//  - tx exists and succeeded on-chain
//  - tx is fresh (created within maxAgeSecs; stale proofs expire)
//  - tx emitted the configured vault's `pay` event
//  - event merchant is exactly this merchant
//  - event amount is exactly the price (no under/over-payment games)
//  - if the merchant configured an accepted-agents list, the paying
//    agent (pay event topic) is on it; by default any agent of the
//    vault is accepted — the vault policy is the spending gate, and
//    the accepted agent is reported back to the caller either way
// The hash is marked redeemed only after every check passes.
import * as StellarSdk from "@stellar/stellar-sdk";

export function createVerifier({ rpc, vault, merchant, priceStroops, replayStore, maxAgeSecs = 600, now = () => Date.now(), allowedAgents = null }) {
  return async function verifyLeashPayment(txHash) {
    if (!vault) return { ok: false, reason: "vault not configured" };
    if (!/^[0-9a-f]{64}$/.test(txHash ?? ""))
      return { ok: false, reason: "malformed tx hash" };
    if (replayStore.has(txHash)) return { ok: false, reason: "tx already redeemed" };

    let tx;
    try {
      tx = await rpc.getTransaction(txHash);
    } catch {
      return { ok: false, reason: "tx not found" };
    }
    if (!tx || tx.status === "NOT_FOUND") return { ok: false, reason: "tx not found" };
    if (tx.status !== "SUCCESS") return { ok: false, reason: `tx status ${tx.status}` };

    const createdAtMs = (tx.createdAt ?? 0) * 1000;
    if (!createdAtMs || now() - createdAtMs > maxAgeSecs * 1000)
      return { ok: false, reason: "payment proof expired" };
    if (createdAtMs - now() > 120_000)
      return { ok: false, reason: "payment proof from the future" };

    const events = (tx.events?.contractEventsXdr ?? []).flat();
    let sawVaultPay = false;
    for (const ev of events) {
      const contractId = ev.contractId
        ? StellarSdk.StrKey.encodeContract(Buffer.from(ev.contractId.value))
        : null;
      if (contractId !== vault) continue;
      const topics = ev.body.v0.topics.map((t) => StellarSdk.scValToNative(t));
      if (topics[0] !== "pay" || topics.length !== 3) continue;
      sawVaultPay = true;
      const [, agent, eventMerchant] = topics;
      const amount = BigInt(StellarSdk.scValToNative(ev.body.v0.data));
      if (eventMerchant !== merchant) return { ok: false, reason: "wrong merchant" };
      if (amount !== BigInt(priceStroops))
        return { ok: false, reason: "amount does not equal price" };
      if (allowedAgents && !allowedAgents.includes(agent))
        return { ok: false, reason: "agent not accepted by merchant" };
      replayStore.add(txHash);
      return { ok: true, agent, amount: amount.toString() };
    }
    return {
      ok: false,
      reason: sawVaultPay ? "no matching vault pay event" : "no vault pay event in tx",
    };
  };
}
