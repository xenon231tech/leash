// Faithful JS model of contracts/leash-vault/src/lib.rs (v2) policy
// semantics, for property testing WITHOUT touching contracts/.
// Mirrors: check order in pay(), UTC day buckets, set_policy resetting
// spent_today + revoked, registry cap 64, typed errors by name.
// It does NOT model: auth signatures, TTL/archival, token trustlines,
// resource fees, or i128 overflow panics (JS BigInt never overflows —
// see SECURITY-AUDIT.md finding L1). A passing model test proves the
// *spec* is self-consistent; it does not prove the Rust implements it.
// Port spec for real contract fuzzing is in ../SECURITY-AUDIT.md §6.

export const DAY_SECS = 86_400n;
export const MAX_AGENTS = 64;

export class VaultModel {
  constructor(owner, token) {
    this.owner = owner;
    this.token = token;
    this.balance = 0n;
    this.agents = []; // registry, registration order
    this.policies = new Map(); // agent -> policy
    this.now = 0n; // ledger timestamp, seconds
  }

  deposit(from, amount) {
    if (amount <= 0n) return "InvalidAmount";
    this.balance += amount;
    return null;
  }

  setPolicy(agent, perTxCap, dailyCap, expiry, allowlist) {
    if (perTxCap <= 0n || dailyCap <= 0n || perTxCap > dailyCap) return "InvalidPolicy";
    if (expiry <= this.now) return "InvalidPolicy";
    if (!this.policies.has(agent)) {
      if (this.agents.length >= MAX_AGENTS) return "TooManyAgents";
      this.agents.push(agent);
    }
    this.policies.set(agent, {
      per_tx_cap: perTxCap,
      daily_cap: dailyCap,
      spent_today: 0n, // reset on every replacement (v2 semantics)
      day_bucket: this.now / DAY_SECS,
      expiry,
      revoked: false, // cleared on every replacement
      allowlist: [...allowlist],
    });
    return null;
  }

  revoke(agent) {
    const p = this.policies.get(agent);
    if (!p) return "NoPolicy";
    p.revoked = true;
    return null;
  }

  pay(agent, merchant, amount) {
    if (amount <= 0n) return "InvalidAmount";
    const p = this.policies.get(agent);
    if (!p) return "NoPolicy";
    if (p.revoked) return "Revoked";
    if (this.now >= p.expiry) return "Expired";
    if (amount > p.per_tx_cap) return "PerTxCapExceeded";
    if (!p.allowlist.includes(merchant)) return "MerchantNotAllowed";
    const today = this.now / DAY_SECS;
    if (p.day_bucket !== today) {
      p.day_bucket = today;
      p.spent_today = 0n;
    }
    if (p.spent_today + amount > p.daily_cap) return "DailyCapExceeded";
    if (amount > this.balance) return "InsufficientBalance";
    p.spent_today += amount;
    this.balance -= amount;
    return null;
  }

  withdraw(to, amount) {
    if (amount <= 0n) return "InvalidAmount";
    if (amount > this.balance) return "InsufficientBalance";
    this.balance -= amount;
    return null;
  }
}
