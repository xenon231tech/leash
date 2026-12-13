# Leash — mainnet readiness checklist (phase 7)

**Date:** 13 December 2026 · **Status: NOT mainnet-ready. No mainnet
deploy, transaction, or key exists.** This document is the gate list
that must be cleared, in order, before anyone deploys Leash to Stellar
mainnet or funds a mainnet vault. Config template:
[`mainnet.config.example.json`](mainnet.config.example.json) (no
secrets, every gate defaults to `false`).

Nothing here authorizes a mainnet action. Deploying to mainnet moves
real money and needs the owner's explicit, separate approval at that
time.

## 1. Network facts (verified 13 Dec 2026)

| Item | Value | Source |
|---|---|---|
| Network passphrase | `Public Global Stellar Network ; September 2015` | [Stellar networks](https://developers.stellar.org/docs/networks) |
| Network ID | `7ac33997544e3175d266bd022439b22cdb16508c01163f26e5cb2a3e1045a979` | same |
| Stellar RPC | **Third-party providers only — SDF runs no public mainnet RPC** | same |
| Testnet passphrase (never reuse) | `Test SDF Network ; September 2015` | same |

Rules that follow from this:

- Pick an RPC provider from Stellar's provider list, or run your own.
  Verify `getNetwork` returns the mainnet passphrase before signing
  anything; a testnet passphrase in a mainnet build fails every tx,
  and the reverse mistake is worse. Public no-signup endpoints exist
  (e.g. `https://mainnet.sorobanrpc.com`) but a production service
  needs a provider with rate limits, retention, and support that fit
  the merchant verification window (pay-event lookups) — RPC event
  retention is a bounded recent window, so long-term audit history
  needs an indexer/archive, not RPC alone.
- Configure a **fallback RPC** and alert on divergence. Merchant
  verification and the dashboard must never silently trust one
  endpoint.
- Scripts must pass network explicitly; never rely on a CLI default
  network (a changed default silently retargets commands).

## 2. Assets — mainnet USDC / EURC (verified)

Stellar classic assets reach Soroban through a Stellar Asset Contract
(SAC) whose ID is deterministically derived from asset code + issuer +
network passphrase. Both IDs below were derived locally with
`@stellar/stellar-sdk` 17.5.0 (`new Asset(code, issuer).contractId(Networks.PUBLIC)`)
and cross-checked against published sources.

| Asset | Issuer (classic) | Mainnet SAC contract ID | Decimals |
|---|---|---|---|
| USDC | `GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN` | `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75` | 7 |
| EURC | `GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2` | `CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV` | 7 |

Verification trail:

- USDC SAC matches the table in Stellar's official docs
  ([Cross-chain USDC transfers](https://developers.stellar.org/docs/tokens/cross-chain-transfers):
  mainnet `CCW67TSZ…MI75`, testnet `CBIELTK6…DAMA` — the testnet value
  is exactly the token our testnet vault already uses, which validates
  the derivation method end-to-end).
- USDC/EURC issuer accounts match Circle's published Stellar asset
  identifiers (`USDC-GA5ZSE…KZVN`, `EURC-GDHU6W…PP2`); EURC's derived
  SAC `CDTKPWPL…BQLV` additionally matches independent ecosystem
  listings (Soroswap/Blend/Dune label tables).
- **Re-verify character-for-character against Circle's official
  contract-address pages at deploy time anyway.** Look-alike assets
  with the same code and a different issuer are the classic Stellar
  scam; the vault's token is immutable after deploy, so a wrong SAC
  ID is unrecoverable for that vault.
- USDT0: mentioned in the README as mainnet-only roadmap. **No USDT0
  contract ID is verified in this document** — do not put one in
  config until it's verified the same way.
- Issuer powers: Circle can freeze/clawback USDC/EURC balances under
  its compliance policies. A frozen vault balance is frozen regardless
  of Leash policy. Disclose this; it's a property of the asset, not a
  Leash bug.
- Trustlines: owner and merchant G-accounts need a trustline for the
  asset before they can hold it (0.5 XLM reserve each). The vault
  contract itself holds SAC balance without a classic trustline.
  A merchant without a trustline makes `pay` fail atomically.

## 3. Costs to budget (mainnet, order-of-magnitude)

No XLM price is assumed; re-price at deploy time. Testnet fee data is
a floor, not a quote — mainnet resource fees move with load/surge.

- **Accounts:** base reserve 0.5 XLM; a new G-account locks 1 XLM
  (2 reserves), +0.5 XLM per trustline/signer/data entry. Owner,
  each agent, merchant, sponsor/relayer channel accounts.
- **Contract deploy:** wasm upload + instance creation resource fees
  + storage rent for instance/code entries. Simulate the exact deploy
  against mainnet RPC (simulation is free and signless) to get the
  real number before funding the deployer.
- **Per payment:** testnet proof charged 9,131 stroops
  (0.0009131 XLM) for a sponsored `pay` including resource fee;
  budget a multiple of that for mainnet surge, and make clients set
  fee caps deliberately instead of accepting defaults.
- **Storage rent, ongoing:** instance + one persistent entry per agent
  policy, bumped to ~29 days on activity. An idle vault archives
  (restorable, rent on restore). Someone — owner, agent, or sponsor —
  pays every bump; decide who, and monitor TTL so archival never
  surprises a merchant mid-checkout.
- **Relayer/sponsor:** if fees are sponsored, the sponsor float is a
  hot wallet: size it, cap it daily, alert on drain rate.
- **RPC/indexer:** provider tier that covers event retention for the
  merchant verification + dispute window.

## 4. Audit & code gates (all must pass)

From [SECURITY-AUDIT.md](SECURITY-AUDIT.md) §7 — summarized, that
document controls:

- [ ] v3 diff re-audited; `node scripts/audit-static.mjs` = 0 FAIL
- [ ] Auth-negative tests + contract-level fuzz green in CI
      (SECURITY-AUDIT §6.2 — today all 18 tests mock auth)
- [ ] M1 (policy replacement resets daily counter) fixed, or the
      behavior explicitly accepted in owner-facing copy
- [ ] Owner is multisig / multi-signer smart account, never one hot
      key (M3); recovery path tested
- [ ] Reproducible build: rebuilt wasm hash == deployed wasm hash;
      source verified/published so funders can check the code
- [ ] Independent external audit before third-party funds or any
      "audited" marketing claim (until then: "internally reviewed")
- [ ] Merchant server hardened for mainnet: replay store is a real
      database (today: JSON file, single process), proof freshness +
      single-redemption enforced under concurrency, RPC fallback
- [ ] Dashboard: demo vault clearly labeled, "create your own vault"
      flow is the only deposit path, connected-address == owner check
      before owner actions (already a known priority fix)
- [ ] Sponsor endpoint abuse rails live (PASSKEY-SPONSORED-FEES §1)
      if sponsored fees are offered
- [ ] TVL ramp plan: initial balance/caps sized for total-loss
      survivability, raised only after a clean operating period

## 5. Monitoring (live before first mainnet deposit)

- Vault balance, per-agent `spent_today` vs daily cap (alert at
  80%/100%), revoked/expired policies still being attempted.
- Every `pay`/`policy`/`revoke`/`withdraw` event indexed off-chain
  (RPC retention is short); alert on any `withdraw` and any
  `set_policy` — those are owner-key actions and should never be a
  surprise.
- Storage TTL for instance + each policy entry; alert below the
  100k-ledger bump threshold, page before archival.
- Sponsor/relayer float balance + fee burn rate; RPC health and
  `getNetwork` passphrase assertion on every deploy/config change.
- Merchant verification failures (replay attempts, stale proofs,
  wrong-amount) as a security signal, not just logs.

## 6. Incident / revoke runbook

**Agent key compromised or rogue:** `revoke(agent)` immediately —
takes effect at execution; pre-signed pays submitted after inclusion
fail. If several agents are suspect, or the owner key itself may be
compromised, skip revokes: **one `withdraw` of the full balance to a
known-safe owner address freezes everything** (agents then fail with
`InsufficientBalance`). Re-fund only after policies/keys are rotated
(new agent keys; note the registry never frees slots — a fresh vault
may be cleaner).

**Owner key compromised:** race to `withdraw` first from a clean
device; if the attacker wins, funds are gone — there is no on-chain
recovery in v2 (M3). This is why the multisig/smart-account gate
exists. Afterwards: new vault, new owner, public post-mortem, notify
merchants to stop accepting the old vault ID.

**Owner key lost:** funds are locked except agent spending to
allowlisted merchants until policy expiry. No recovery exists.
Prevention only: multi-signer owner + tested backup.

**Vault archived (idle > ~29 days):** not an incident. First
transaction back must include restore footprint + rent; verify the
client path on testnet before mainnet (M5).

**RPC/provider outage:** fail over to fallback RPC; merchants should
fail closed (402, don't serve) rather than serve unverified.

**Issuer freeze:** if Circle freezes the vault/merchant balance,
Leash cannot override it. Escalate through Circle's process; pause
new deposits; communicate.

**Suspected contract bug:** withdraw-all freeze first, investigate
second. There is no pause function; emptying the vault is the pause.

## 7. Legal / KYC / prize notes (not legal advice)

- **Hackathon prize:** winning teams typically must complete identity
  verification (ID + selfie KYC) and tax forms (e.g. W-8BEN for
  non-US winners) within a fixed window after results — check the
  current Stellar Hacks / DoraHacks terms for the exact provider,
  deadline, and payout asset/network before assuming prize money is
  receivable. Keep the payout wallet under the same control as the
  submitting identity.
- **Custody analysis:** Leash as designed is self-custodial (owner
  funds their own vault, agents spend under policy). The moment a
  hosted service holds sponsor/relayer keys, submits transactions for
  users, or can move user funds, money-transmission / e-money /
  custody licensing questions arise that vary by jurisdiction
  (including Indonesia, and the EU/US if users there are served).
  Get counsel before operating a hosted mainnet service; a
  software-only, self-hosted release is a different risk profile.
- **Sanctions/AML:** an allowlist is a spending control, not a
  compliance program. If operating a service, screening obligations
  for merchants/agents and issuer freeze cooperation need a policy.
- **Tax:** agent payments, fee sponsorship, and prize income all have
  tax consequences for the operator; keep the on-chain event export
  (CSV/history) as books from day one.
- **Terms/privacy:** policies, allowlists, and payments are public
  on-chain forever (audit L10) — user terms must say so plainly.
  "Daily cap" copy must disclose UTC buckets, the midnight window
  (L6), and the policy-replacement reset (M1) until fixed.

## 8. Deploy-day sequence (when, and only when, gates pass)

1. Freeze code; record git commit + `lib.rs` sha256; reproducible
   build; compare wasm hash.
2. Simulate deploy + first `set_policy` + first `pay` against mainnet
   RPC; record expected fees/rent.
3. Verify SAC ID from Circle's page, character-for-character, by two
   people / two sources; assert passphrase via `getNetwork`.
4. Deploy with owner = multisig/smart account; deposit a
   survivable-loss amount; set one agent policy with small caps.
5. Run the full rogue-agent demo against mainnet with tiny amounts;
   verify events, monitoring alerts, and the withdraw-freeze path.
6. Publish contract ID, wasm hash, audit docs, and honest-limits copy
   together. Ramp TVL only after a clean period.

## 9. Suggested README wording (exact, for the integrator)

> **Mainnet: not deployed.** Leash is testnet-only today. The
> mainnet gate list — external audit, auth-negative tests, multisig
> owner, reproducible build, monitoring, incident runbook — is in
> `docs/MAINNET-READINESS.md`, with verified mainnet USDC/EURC SAC
> IDs and a no-secrets config template. Do not send real funds to any
> Leash vault until that checklist is cleared and a mainnet contract
> ID is published here.
