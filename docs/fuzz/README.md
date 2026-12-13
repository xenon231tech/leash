# docs/fuzz — property tests for the Leash vault policy spec

Runnable today, without touching `contracts/`:

```bash
node docs/fuzz/property-tests.mjs          # model properties, seeded, ~1s
node docs/fuzz/check-testnet-invariants.mjs # read-only live-vault invariants
node scripts/audit-static.mjs               # static source tripwires
```

- `policy-model.mjs` mirrors v2 `lib.rs` semantics exactly (check
  order, UTC day buckets, `set_policy` resetting the daily counter,
  64-agent registry). It does not model auth, TTL/archival,
  trustlines, fees, or i128 overflow.
- `property-tests.mjs` runs 200,000 seeded random operations and
  checks conservation, cap, allowlist, revoke/expiry, failure-atomicity,
  registry, and isolation invariants after every operation, plus
  deterministic boundary cases.
- `check-testnet-invariants.mjs` simulates read-only calls against the
  deployed testnet vault from `deployment.json` and asserts the same
  invariants on live state. No keys, no transactions.

Passing here proves the **spec** is self-consistent, not that the Rust
implements it. The contract-level fuzz + auth-negative test spec for
the integrator is in [`../SECURITY-AUDIT.md`](../SECURITY-AUDIT.md) §6.2.
