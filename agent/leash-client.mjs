// Leash agent client: buys paid API resources through the owner's
// vault instead of a raw funded key. One client per agent identity —
// many agents can share one vault, each with its own on-chain policy
// (caps, allowlist, expiry, revoke); instantiate one LeashClient per
// agent keypair.
//
// Flow: GET resource -> 402 with `x-leash-terms` header -> call
// vault.pay(agent, merchant, amount) (policy enforced on-chain) ->
// retry with `x-leash-payment: <tx hash>` -> 200.
//
// Vault v3 approval threshold: if pay() is rejected in simulation
// with ApprovalRequired (#13, amount above the owner's threshold),
// the client falls back to request_payment(agent, merchant, amount,
// ttl), which queues the payment in the owner's approval inbox.
// Nothing is paid yet: fetchProtected then returns
// {status: 402, approvalPending: {id, requestTxHash}, ...} instead of
// retrying, and the caller retries the resource later with the
// approve_payment tx hash once the owner approves (the approved
// payment emits the same `pay` event the merchant verifies).
import { callVault, payArgs, payAgentArgs, requestPaymentArgs } from "./vault.mjs";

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

  /** Pay `stroops` to `merchant` from the vault. Returns tx hash.
   *  Throws with .contractError.name === "ApprovalRequired" when the
   *  amount is above the owner's approval threshold (v3). */
  async pay(vaultId, merchant, stroops) {
    const { hash } = await callVault(
      this.agent, vaultId, "pay",
      payArgs(this.agent.publicKey(), merchant, stroops),
    );
    return hash;
  }

  /** Agent-to-agent payment (vault v5 pay_agent): pay another agent
   *  from this agent's policy allowance. The recipient is an agent
   *  address, not a merchant; caps/allowlist/revoke still apply per
   *  the contract. Returns tx hash. On a pre-v5 vault this fails in
   *  simulation and nothing is submitted. */
  async payAgent(vaultId, toAgent, stroops) {
    if (toAgent === this.agent.publicKey())
      throw new Error("agent cannot pay itself");
    const { hash } = await callVault(
      this.agent, vaultId, "pay_agent",
      payAgentArgs(this.agent.publicKey(), toAgent, stroops),
    );
    return hash;
  }

  /** Queue an above-threshold payment for owner approval (v3
   *  request_payment). Returns {id, requestTxHash}; the payment only
   *  executes when the owner calls approve_payment(id). */
  async requestPayment(vaultId, merchant, stroops, ttlSecs = 3600) {
    const { hash, retval } = await callVault(
      this.agent, vaultId, "request_payment",
      requestPaymentArgs(this.agent.publicKey(), merchant, stroops, ttlSecs),
    );
    return { id: retval == null ? null : String(retval), requestTxHash: hash };
  }

  /** Pay, or queue for approval when above the threshold.
   *  Returns {paid: true, hash} or {paid: false, approvalPending}. */
  async payOrRequest(vaultId, merchant, stroops, ttlSecs = 3600) {
    try {
      return { paid: true, hash: await this.pay(vaultId, merchant, stroops) };
    } catch (err) {
      if (err?.contractError?.name !== "ApprovalRequired") throw err;
      return {
        paid: false,
        approvalPending: await this.requestPayment(vaultId, merchant, stroops, ttlSecs),
      };
    }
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
    const outcome = await this.payOrRequest(
      vaultId, terms.merchant, BigInt(terms.amountStroops));
    if (!outcome.paid) {
      // Above the owner's approval threshold: queued, not paid. The
      // merchant resource stays locked until the owner approves.
      return {
        status: 402, body: await safeJson(first), paymentTxHash: null,
        terms, approvalPending: outcome.approvalPending,
      };
    }
    const paymentTxHash = outcome.hash;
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
