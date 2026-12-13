// Leash agent client: buys paid API resources through the owner's
// vault instead of a raw funded key. One client per agent identity —
// many agents can share one vault, each with its own on-chain policy
// (caps, allowlist, expiry, revoke); instantiate one LeashClient per
// agent keypair.
//
// Flow: GET resource -> 402 with `x-leash-terms` header -> call
// vault.pay(agent, merchant, amount) (policy enforced on-chain) ->
// retry with `x-leash-payment: <tx hash>` -> 200.
import { callVault, payArgs } from "./vault.mjs";

export class LeashClient {
  constructor({ agentKeypair, vaultId = null, fetchImpl = fetch }) {
    this.agent = agentKeypair;
    this.vaultId = vaultId; // optional override; normally read from 402 terms
    this.fetch = fetchImpl;
  }

  /** This agent's address (its policy identity in the vault). */
  get address() {
    return this.agent.publicKey();
  }

  /** Pay `stroops` to `merchant` from the vault. Returns tx hash. */
  async pay(vaultId, merchant, stroops) {
    const { hash } = await callVault(
      this.agent, vaultId, "pay",
      payArgs(this.agent.publicKey(), merchant, stroops),
    );
    return hash;
  }

  /**
   * GET a paid resource, settling via the vault when challenged.
   * Returns {status, body, paymentTxHash, terms}.
   */
  async fetchProtected(url) {
    const first = await this.fetch(url);
    if (first.status !== 402) {
      return { status: first.status, body: await safeJson(first), paymentTxHash: null, terms: null };
    }
    const termsHeader = first.headers.get("x-leash-terms");
    if (!termsHeader)
      throw new Error("402 without x-leash-terms: this merchant does not accept Leash payments");
    const terms = JSON.parse(termsHeader);
    const vaultId = this.vaultId ?? terms.vaultContractId;
    if (!vaultId) throw new Error("no vault contract id in Leash terms");
    const paymentTxHash = await this.pay(vaultId, terms.merchant, BigInt(terms.amountStroops));
    const second = await this.fetch(url, {
      headers: { "x-leash-payment": paymentTxHash },
    });
    return { status: second.status, body: await safeJson(second), paymentTxHash, terms };
  }
}

async function safeJson(res) {
  const text = await res.text();
  try { return JSON.parse(text); } catch { return text; }
}
