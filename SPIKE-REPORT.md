# Leash — Phase 1 spike report

Date: 2026-12-13. Network: Stellar **testnet only**. No mainnet, no user funds.
Product: **Leash** — "Put your AI agent on a leash."

## Verdict up front

**Ship design A (custom Soroban allowance vault).** It is proven
end-to-end on testnet in this phase: deploy, deposit, policy, agent
payment, overspend rejection, merchant server verification, replay
rejection. Design B (OZ smart account as stock x402 payer) is **not
proven** with stock facilitators and stays a stretch goal; evidence
below.

## Toolchain (installed this phase)

| Tool | Version |
|---|---|
| rustc / cargo | 1.100.1 (rustup, minimal profile) |
| wasm targets | `wasm32v1-none` (Soroban), `wasm32-unknown-unknown` |
| stellar-cli | 30.0.1 (prebuilt x86_64 linux tarball) |
| soroban-sdk | 30.0.0 |
| Node | v24.22.1 |
| @stellar/stellar-sdk | 17.5.0 |
| @x402/{core,fetch,stellar,express} | 2.34.0 |
| express | 5.3.0 |

**Blocker found:** stellar-cli cannot reach the network from this VM
(`client error (Connect)` with and without proxy env; Node/curl work
through the egress proxy, reqwest does not). Workaround used
everywhere: stellar-cli for offline `contract build`, Node SDK for
all chain operations. Friendbot funding also failed via CLI and was
done via direct HTTPS.

## Testnet identities

Secrets in `~/.config/stellar-allowance/` (dir 700, files 600), never
committed. Funded by friendbot (10,000 XLM each).

| Role | Address | USDC after setup |
|---|---|---|
| owner | `GDOEW2OAKV7O5ROZJ3AOCA3W7XJJ3FKBI2BXI57L2UCLHJEKHDAKNEKV` | 100 |
| agent | `GDG74QDZXYPBAT67YBKK7VDHYGTEZBSIWDWKWZKTLFT4OZ6G76YBTU2M` | 5 |
| merchant | `GC5V3LZ2OM4SMLSOPTAQZEOELLB5R4KGR5PUEZ5UUHG43J6XGCE7TYWD` | 1 |

USDC trustlines + acquisition via self path payment (XLM→USDC),
`scripts/setup-accounts.mjs`. USDC contract
`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`
(verified: SDK-derived SAC id matches docs), 7 decimals.
Setup txs: owner trustline `2e3b3ed6…`, acquire `6fb4ecda…`;
agent trustline `1f700237…`, acquire `2eaf5a6d…`;
merchant trustline `ba93cf08…`, acquire `a77b0186…`.

## Stock x402 proof (task 3) ✅

Paid Stellar's demo endpoint
`https://stellar.org/x402-demo/api/protected/testnet` from the agent
account with `@x402/stellar` + `@x402/fetch`
(`agent/pay-x402-demo.mjs`):

- Unpaid request → `402`, terms: exact scheme, `stellar:testnet`,
  amount `100000` stroops (0.01 USDC), fees sponsored.
- Paid request → `200`, settlement tx
  **`fedd3bd0b739c7a4c0f3805e83be605a06249f1c80355d7cfbc495e2f27c9dcf`**
- Verified on Horizon: successful, ledger 6221136. Agent USDC
  5 → 4.99, XLM unchanged (facilitator sponsored the fee).

## Architecture spike: A vs B (task 4)

### A — Custom allowance vault ✅ proven

`contracts/leash-vault` (Rust, soroban-sdk 30): owner deposits USDC,
sets per-agent policy (per-tx cap, daily cap with UTC day rollover,
expiry, merchant allowlist, revoke), agent calls
`pay(merchant, amount)`, contract enforces everything before
transferring and emits a `pay` event. Merchant server
(`server/index.mjs`) serves a standard x402 402 challenge, accepts
Leash payments by verifying the vault `pay` event on-chain
(replay-guarded), and also mounts stock x402 exact middleware.

Proven on testnet (see below). No facilitator dependency for the
Leash rail — settlement is a direct contract call.

### B — OZ smart account as stock x402 payer ❌ not proven

Evidence gathered, no settled tx:

- Coinbase testnet facilitator `/supported`: `exact` on
  `stellar:testnet` with `areFeesSponsored`, but **no
  smart-wallet support flag for Stellar** (Solana entry has
  `smartWalletSupported: true`; Stellar entry does not).
- OpenZeppelin facilitator testnet
  (`channels.openzeppelin.com/x402/testnet`) requires an API key:
  `/supported` returns `401 Unauthorized` without one.
- Rail402 docs show smart-account (C-address) payers with delegated
  signers working — but only with **their** facilitator and the
  `upto` scheme (`signerAuthorizations`), not stock `exact` through
  Coinbase/OZ facilitators.
- Worse: in this phase the Coinbase facilitator's `/verify` **timed
  out (90s) on all 3 attempts** even for a plain G-address exact
  payment to our own server (challenge verified correct: 500000
  stroops, right asset/payTo, fees sponsored; agent USDC unchanged,
  no settlement). The demo endpoint payment worked, so x402 on
  Stellar works — but that facilitator path is currently unreliable
  from here.

Conclusion: B would need an OZ smart-account deployment, manual
auth-entry crafting for the delegated signer, and a facilitator that
accepts it — none proven, real schedule risk. **Ship A.** Revisit B
only as a stretch after A is demo-complete; the vault design does not
preclude adding a smart-account rail later.

## Contract + deployment (task 5) ✅

- Unit tests: **11/11 pass** (`cargo test`): deposit, pay within cap,
  per-tx cap rejected, daily cap rejected, daily window rollover,
  non-allowlisted merchant rejected, expired rejected, revoked
  rejected, no-policy rejected, owner withdraw, invalid policy
  rejected. (5 deprecation warnings: `events().publish` — migrate to
  `#[contractevent]` in phase 2.)
- Wasm: `stellar contract build`, 7,737 bytes, wasm32v1-none.
- Deployed to testnet via Node SDK (`scripts/deploy-vault.mjs`,
  `deployment.json`):
  - Vault: **`CCUGHK54NML4QPUJ7HSE56S5JDWG3BSPMQB6ARSKMYURWBEXXRDC67WB`**
  - Upload tx `c7f26470dd60eb3728a37ae28d27af9a5156e5b16ea4fd1765f2a6517858ffbf`
  - Create tx `29646665e3c327f428e076863699e13422d03a99402f21d0403379f833a42387`
- Real flow (`scripts/leash-flow.mjs`): owner deposit 20 USDC
  (`4a389f0c…`), set policy per-tx 1 / daily 2 USDC, 7-day expiry,
  allowlist [merchant] (`ae932e71…`), agent `pay` 0.05 USDC
  (**`2aed2178240e3daedabd028a0c753f9202ccb4c72f999d4f1e088e01ece61d15`**),
  merchant USDC 1 → 1.05. Rogue overspend attempt (1.5 USDC)
  rejected in simulation: `Error(Contract, #7)` = PerTxCapExceeded.
- Merchant server dual rail tested locally: unpaid → 402; Leash tx
  hash → 200 with agent/amount from the on-chain event; replay of
  same hash → 402 "tx already redeemed"; bogus hash → 402. Stock
  exact rail: challenge correct, facilitator verify timeout (above).

## Repo scaffold

`README.md` (honest status), `contracts/leash-vault/`, `agent/`
(demo + generic x402 payer), `server/` (dual-rail paid API),
`dashboard/` (static landing placeholder following
DESIGN-REFERENCE.md: black bands, mustard pill `#F2D24B`, pastel
policy tiles, safeguards marquee, giant "leash" footer wordmark —
values are labelled example, not live yet), `scripts/`, `.gitignore`,
`deployment.json`. Git initialized locally, **not pushed**.

## Blockers / honest gaps

1. stellar-cli networking broken via VM proxy (workaround: Node SDK).
2. Coinbase testnet facilitator `/verify` timeouts (3/3) for our
   server's stock rail. OZ facilitator needs API key. Leash rail
   unaffected.
3. Dashboard is static; no wallet connect, no live vault reads yet.
4. Agent Leash client (pay via vault + present hash automatically)
   not written yet — flow script proves the contract calls.
5. `events().publish` deprecation warnings to clean up.
6. Replay guard is in-memory (demo-grade; persist in phase 2).
7. Server 402 challenge does not yet advertise Leash terms in an
   extension field — agents currently need out-of-band vault info.

## Next steps (phase 2)

1. Agent Leash client: read 402 → `vault.pay()` → retry with hash;
   demo script: normal pay, overspend rejected, revoke, locked out.
2. Dashboard wired to live vault (policy, spent today, events) +
   owner actions (deposit, set policy, revoke) via Freighter/Varial
   or scripted signer for demo.
3. Advertise Leash terms in 402 response; persist replay guard.
4. Retry stock rail with OZ facilitator API key or self-hosted
   facilitator; keep Leash rail primary.
5. `#[contractevent]` migration, more tests (auth failures, multiple
   agents), README run-through from clean clone, demo video.
6. Public GitHub repo + DoraHacks submission fields.
