# Leash

**Put your AI agent on a leash.**

On-chain spending limits for AI agents that pay for APIs in USDC over
[x402](https://www.x402.org/) on Stellar. Live on **Stellar testnet**.

- **Website (live dashboard):** https://leash-xenon231techs-projects.vercel.app/
- **Repository:** https://github.com/xenon231tech/leash

## The problem

An AI agent with an x402 client and a funded key can spend until the
balance is gone. Today's spending caps live in the agent's own code
(client-side `spendControls`) — a prompt-injected or buggy agent can
ignore them, and a compromised agent key puts the whole balance at
risk.

## How Leash works

1. **Owner** funds a Leash vault (Soroban contract) with USDC and sets
   a policy for the agent: per-transaction cap, daily cap, expiry,
   merchant allowlist, instant revoke.
2. **Agent** holds its own key. The merchant API returns a standard
   x402 `402` challenge plus Leash terms (`x-leash-terms` header). The
   agent settles by calling `vault.pay(agent, merchant, amount)` —
   the contract checks every policy rule on-chain before any token
   moves — then retries with the tx hash in `x-leash-payment`.
3. **Merchant** verifies the vault's `pay` event on-chain before
   serving: exact amount, exact merchant, fresh proof (≤10 min),
   single redemption (persistent replay guard). Normal wallets can
   still pay the same endpoint with the stock x402 exact scheme
   through a facilitator.

The agent never holds the owner's funds and cannot exceed the policy,
even if its key is compromised. The owner can revoke in one
transaction.

```
Owner ──deposit USDC──▶ ┌─────────────┐ ◀──set_policy / revoke── Owner
                        │ Leash vault │     (per-tx cap, daily cap,
Agent ──pay()─────────▶ │  (Soroban)  │      allowlist, expiry)
  │                     └──────┬──────┘
  │ 402 + x-leash-terms        │ USDC transfer + pay event
  ▼                            ▼
Merchant API ──verify pay event on-chain──▶ serve resource (200)
Normal wallet ──stock x402 exact via facilitator──▶ same endpoint
```

## Who it's for

Anyone giving an AI agent a budget: developers running autonomous
agents that buy data/compute per call, teams that want a hard cap and
an audit trail (every payment is an on-chain event), and API sellers
who want agent customers without trusting agent-side limits.

## One-command demo

Prereqs: Node ≥ 22. (Rust + stellar-cli only needed to rebuild the
contract.) The demo uses pre-funded testnet identities whose keys live
in `~/.config/stellar-allowance/` (mode 600, never committed); on a
fresh clone, create your own with `stellar keys generate` +
`node scripts/setup-accounts.mjs`, then `node scripts/deploy-vault.mjs`.

```bash
npm install
npm run demo
```

The rogue-agent demo runs end to end on testnet with real
transactions (price 0.05 USDC, per-tx cap 0.10, daily cap 5.00 —
amounts chosen so reruns never hit the daily cap):

1. Owner tops up the vault if needed, sets the agent policy.
2. Agent buys the paid API through the vault → `200`.
3. Rogue agent tries to pay 0.50 in one go → contract rejects
   (`PerTxCapExceeded`); the doomed tx is submitted and fails
   on-chain, no funds move.
4. Owner revokes the agent.
5. Agent tries to buy again → rejected (`Revoked`).
6. Owner re-enables with a fresh policy; agent buys → `200`.
7. Replay of the first payment hash → `402 tx already redeemed`.

Dashboard (live testnet data, owner console via Freighter) is deployed at
https://leash-xenon231techs-projects.vercel.app/ — or run it locally:

```bash
npm run dashboard   # http://localhost:4022
```

Merchant API standalone:

```bash
MERCHANT_ADDRESS=<G...> VAULT_CONTRACT_ID=<C...> npm run server
# GET /api/protected   402 challenge (stock x402 + x-leash-terms)
# GET /leash/terms     Leash payment terms as JSON
# GET /leash/policy?agent=<G...>   live on-chain policy summary
```

Tests:

```bash
npm run test:server     # 6 tests: verify/replay/expiry/wrong-amount/…
npm run test:contract   # 12 Rust unit tests (policy enforcement + event format)
```

## Live testnet deployment

- Vault: `CA5O6GDSFCIKONKGXGFPH4TBR7HZRSYCTCR3IYXV2ZL73SEJYMWB7VMO`
  ([explorer](https://stellar.expert/explorer/testnet/contract/CA5O6GDSFCIKONKGXGFPH4TBR7HZRSYCTCR3IYXV2ZL73SEJYMWB7VMO))
- Token: testnet USDC `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`
- Sample payments:
  [`42471685…`](https://stellar.expert/explorer/testnet/tx/42471685277007b679196a9011b6754b146e7fb2e8dca981e2be2e1c0c1fa043)
  (agent buys API),
  [`5622acc7…`](https://stellar.expert/explorer/testnet/tx/5622acc771a5a53e2f23fc6bdbb8a034b2bb2c31ffd89b249b9ff325d24d970c)
  (rogue overspend, failed on-chain),
  [`496f7700…`](https://stellar.expert/explorer/testnet/tx/496f7700e4f80fd2b339719304cb84a610b99163051872a48d8315f9b2cffc6b)
  (owner revoke)
- Stock x402 proof (phase 1): agent paid Stellar's demo endpoint,
  settlement
  [`fedd3bd0…`](https://stellar.expert/explorer/testnet/tx/fedd3bd0b739c7a4c0f3805e83be605a06249f1c80355d7cfbc495e2f27c9dcf)

See [SPIKE-REPORT.md](./SPIKE-REPORT.md) and
[PHASE2-REPORT.md](./PHASE2-REPORT.md) for full evidence.

## Judging criteria mapping

- **Working product (30)** — deployed vault, one-command demo with
  real testnet txs, live-data dashboard, dual-rail merchant server,
  12 contract + 6 server tests.
- **Innovation (25)** — moves the x402 spending limit from agent code
  into an on-chain policy contract (smart-account-style delegation
  applied to agent payments); combines x402 + Soroban policy
  enforcement, two of Stellar's 2026 tracks.
- **Market fit (25)** — agent budgets are the blocker for autonomous
  API purchasing; owners get hard caps + audit trail, merchants get
  verifiable payment proofs.
- **Code quality (20)** — small auditable contract, strict proof
  verification, persistent replay guard, honest docs, event wire
  format pinned by test.

## Honest limits

- **Testnet only.** Balances are testnet USDC with no real value.
- **Leash rail ≠ stock x402 settlement.** Leash payments settle via
  `vault.pay()` + tx-hash proof, not through an x402 facilitator,
  because stock facilitators do not yet accept smart-account/vault
  payers for the exact scheme (Coinbase testnet facilitator also
  timed out on `/verify` in our phase-1 tests; the OZ facilitator
  needs an API key). The same endpoint accepts stock x402 exact
  payments from normal wallets. The 402 challenge and terms format
  follow x402 conventions.
- Replay guard is a JSON file (single merchant process); a
  multi-instance deployment needs a real database.
- Dashboard owner actions sign via Freighter in the browser; the
  demo identities are script-managed testnet keys.
- Daily cap uses UTC day buckets; policy replacement resets the
  daily counter (documented behavior, also how revoke is undone).

## Layout

- `contracts/leash-vault/` — Soroban vault + policy enforcement (Rust, 12 unit tests)
- `agent/` — Leash client (`leash-client.mjs`), rogue-agent demo, stock x402 payer
- `server/` — dual-rail paid API, strict proof verification, replay store, tests
- `dashboard/` — landing + live dashboard + Freighter owner console
- `shared/` — read-only chain helpers (vault state, pay events)
- `scripts/` — testnet setup, deploy, flow helpers

## License

MIT
