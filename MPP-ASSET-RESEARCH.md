# Leash phase 6B — MPP / second asset / Stellar Registry research

Date: 2026-12-13. Research spike only (read-only; no code changed, no
transactions sent). Context: Leash vault
`CA5O6GDSFCIKONKGXGFPH4TBR7HZRSYCTCR3IYXV2ZL73SEJYMWB7VMO` on Stellar
testnet, token = testnet USDC SAC
`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`, agent pays via
`vault.pay(agent, merchant, amount)` + tx-hash proof (README.md,
PHASE2-REPORT.md).

## Verdicts up front

| Item | Verdict |
|---|---|
| 1a. Merchant accepts stock MPP charge (normal wallet pays) | **Feasible now** on testnet, ~0.5–1 day. No facilitator needed. Dependency pinning is the main trap (see below). |
| 1b. Agent pays an MPP endpoint *through the Leash vault* (policy enforced) | **Not stock-feasible.** MPP charge expects a SEP-41 `transfer` signed by the paying keypair; there is no documented custom-signer / smart-account / vault hook. Honest options ranked below; best provable design = vault funds an MPP **session channel** (policy at funding time), or dual-rail merchant (MPP rail + Leash rail side by side). |
| 1c. MPP session (payment channel) on testnet | **Feasible but experimental**: draft spec, unaudited channel contract per mpp.dev. More moving parts (deploy channel contract first). |
| 2a. EURC second asset on testnet | **Feasible now.** Real Circle testnet EURC exists, faucet exists (captcha = one manual step), vault contract is already token-generic — deploy a second vault instance, no contract change. |
| 2b. USDT0 on testnet | **Blocked / does not exist.** USDT0 is mainnet-only on Stellar; anything called USDT0 on testnet is a mock. Do not claim it. |
| 3a. Publish vault to Stellar Registry (testnet, `unverified/`) | **Feasible now**, cheap (testnet XLM only, no registry fee), no redeploy needed (`publish-hash` + `register-contract`). |
| 3b. "Verified source" badge | **Not guaranteeable today.** Registry namespace ≠ source verification. SEP-55 attested builds exist, but Stellar Expert's verification pipeline was reported not running (12 Nov 2026); SEP-58 reproducible-build verification is newer/emerging. Root-registry listing needs governance. |

---

## 1. MPP (Machine Payments Protocol) on Stellar

### Status / maturity (Dec 2026)

- MPP is an open HTTP-402 payment protocol (Stripe/Tempo origin, announced
  Mar 2026); Stellar is one of its payment methods. Spec drafts live at
  paymentauth.org / mpp.dev; Stellar charge implements
  `draft-stellar-charge-00`.
  Sources: https://www.mpprouter.dev/blog/is-mpp-only-on-tempo ,
  https://mpp.dev/payment-methods
- Official Stellar docs page "MPP on Stellar" (updated 2026-12-01):
  https://developers.stellar.org/docs/build/agentic-payments/mpp
- mpp.dev lists Stellar as **Available** (charge + session, TypeScript
  `@stellar/mpp`), with an explicit footnote: **session is experimental —
  unaudited contract and draft spec**.
  Source: https://mpp.dev/payment-methods
- Live testnet demo: `mpp.stellar.buzz` (0.01 USDC/request); MPP Router runs
  on Stellar mainnet accepting USDC. Source: Stellar docs page above.
- SDK: `@stellar/mpp` (repo `stellar/stellar-mpp-sdk`) on top of core
  framework `mppx`. Latest published version found: **0.7.1** (still latest
  on npm as of late Nov 2026 per downstream users). Subpath exports:
  `@stellar/mpp/charge/server`, `@stellar/mpp/charge/client`,
  `@stellar/mpp/channel/server`, `@stellar/mpp/channel/client`; constants
  `USDC_SAC_TESTNET`, `USDC_SAC_MAINNET`, `XLM_SAC_*`.
  Sources: https://mpp.dev/payment-methods/stellar ,
  https://github.com/nirium-protocol/nirium (MPP charge testnet-verified
  23 Nov 2026, mainnet untested by them)

### ⚠️ Dependency trap (real blocker for naive install)

Leash root `package.json` uses `@stellar/stellar-sdk@^17.5.0`.
`@stellar/mpp@0.7.1` peer-requires `@stellar/stellar-sdk@^15.1.0` and
`mppx@^0.6.29`, and is reported **broken with stellar-sdk 17**
(`prepared.toEnvelope(...).v1 is not a function`). Unpinned
`npm install @stellar/mpp mppx @stellar/stellar-sdk` resolves outside peer
ranges and fails / misbehaves. Known-good pin set (Sep–Oct 2026, multiple
independent reports): `@stellar/mpp@0.7.1`, `mppx@0.6.31`,
`@stellar/stellar-sdk@15.1.0`. Also: exported **mainnet** SAC constants in
0.7.1 were invalid StrKeys (issue #68, fix merged, release pending at last
report) — testnet constants are the ones we'd use; still, hardcode/verify
the SAC address rather than trusting the constant.
Sources: https://github.com/stellar/stellar-dev-skill/pull/97 ,
https://github.com/wasit-dev/wasit/commit/d18a9dd734d08785a44d040c5c94a65fb11e1b96 ,
https://www.mpprouter.dev/blog/mpp-vs-x402-on-stellar

Practical consequence: put MPP code in an **isolated package** (own
`package.json` + lockfile, not hoisted into the Leash workspace root) with
the pinned trio, so the rest of Leash stays on SDK 17.

### How it works

**No facilitator.** Unlike x402 on Stellar (Coinbase testnet / OpenZeppelin
facilitator), MPP Stellar settles natively: server verifies and broadcasts
itself. Source: Stellar docs + https://www.mpprouter.dev/blog/mpp-vs-x402-on-stellar

**Charge intent** (per-request, on-chain):
- Server: `Mppx.create({ secretKey, methods: [stellar.charge({ recipient,
  currency: USDC_SAC_TESTNET, network: 'stellar:testnet', store })] })`,
  gate route with `mppx.charge({ amount })`; unpaid → `402` +
  `WWW-Authenticate: Payment …` challenge; paid → `result.withReceipt(...)`.
  `recipient` may be `G...` or `C...`; `currency` is any SEP-41 contract
  address; optional `feePayer` (envelope/fee-bump signer) = server sponsors
  fees; `store` = replay protection.
- Client: `Mppx.create({ methods: [stellar.charge({ keypair, mode })] })`
  patches `fetch`; on 402 it signs a SEP-41 `transfer` and retries with
  `Authorization: Payment …` credential.
- **Pull mode** (default): client signs Soroban auth entries / tx XDR,
  server simulates, validates, broadcasts. **Push mode**: client broadcasts
  itself, sends `signedHash` credential (tx hash + signature proving control
  of the `from` account), server polls/verifies.
- Settlement ≈5s, one SAC transfer tx per request → clean tx-hash evidence.
Sources: https://mpp.dev/payment-methods/stellar ,
https://developers.stellar.org/docs/build/agentic-payments/mpp/charge-guide

**Session intent** (`channel` in SDK, high-frequency):
- Client deploys a **one-way-channel** Soroban contract, deposits tokens
  once (funder), then signs off-chain ed25519 **cumulative commitments** per
  request; server verifies by simulating `prepare_commitment` (no tx per
  payment), tracks highest commitment; `close()` settles cumulative amount
  in one on-chain tx and refunds remainder to funder. `top_up` refills.
- Server needs channel contract `C...`, commitment public key, store.
  Channel must be deployed before use (testnet or mainnet).
- Spec still in draft; contract unaudited (mpp.dev footnote above).
Sources: https://developers.stellar.org/docs/build/agentic-payments/mpp/channel-guide ,
https://github.com/tempoxyz/mpp/blob/HEAD/src/pages/payment-methods/stellar/session.mdx

**Testnet support:** first-class — `network: 'stellar:testnet'`,
`USDC_SAC_TESTNET`, official charge/session guides are testnet walkthroughs,
live demo on testnet. Merchant recipient needs a testnet USDC trustline;
client funds via Friendbot + Circle faucet (same as Leash today).

### The key question: MPP *under Leash vault policy*?

Stock MPP charge assumes the payer is a **keypair that signs a SEP-41
`transfer` from its own account**. The documented client config is
`keypair`/`secretKey` only — no custom signer, no smart-account
(`__check_auth`) payer, no "pay via my vault contract" hook in the docs or
config tables. Our vault is a custody contract with `pay()`; it is not a
smart account and cannot produce the auth entry MPP expects. Same class of
limitation already documented for stock x402 in the README. Therefore:

- ❌ "Agent pays external MPP endpoint and vault policy is enforced
  on-chain" — **not provable with stock SDK**; claiming it would be false.
- ❌ Forking the client to invoke `vault.pay()` inside an MPP-shaped
  credential — only our own merchant would accept it; it is not
  spec-compliant MPP (credential must be a SEP-41 transfer). Don't dress
  the existing Leash rail in MPP headers and call it MPP.

Honest, provable integrations, ranked:

**Option A — Dual-rail merchant (recommended first step, ~0.5–1 day).**
Add a stock MPP charge rail to the Leash merchant server next to the
existing x402 + Leash rails: same endpoint (or `/api/protected-mpp`)
accepts (i) normal wallets via MPP charge, (ii) agents via Leash vault.
Provable with real testnet tx hashes: MPP pull-mode settlement tx, receipt,
402→200 transcript; plus existing vault `pay` tx. Claim wording: "merchant
accepts MPP, x402, and Leash-vault payments" — true. It does **not** claim
MPP payments are vault-capped.
Steps: isolated `mpp/` package with pinned trio; server route with
`stellar.charge({recipient: merchant, currency: USDC_SAC_TESTNET,
network:'stellar:testnet', store: Store.memory()})` (memory store OK for
demo, note it); client script with agent keypair **funded with its own
testnet USDC** (trustline + Circle faucet — captcha, manual) or reuse an
already-funded identity; capture settlement hash from receipt; add to
demo/README as third rail. Watch: secret key for `MPP_SECRET_KEY` ≥32
bytes; recipient trustline; verify SAC constant equals
`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` before use.

**Option B — Vault-funded MPP session channel (the real "leash on MPP"
story, ~1–2 days, experimental).** Policy is enforced at **funding time**:
agent can only open/top-up a channel with money the vault releases under
policy (per-tx/daily caps, allowlist = channel contract, expiry, revoke
stops further top-ups). Inside the channel, per-request commitments are
off-chain and bounded by the deposited amount — the deposit *is* the hard
cap, which is exactly Leash's thesis applied to MPP session.
Mechanics to verify during build (not documented end-to-end): who must be
channel funder/recipient in the one-way-channel constructor, whether
`top_up` can be called with funds arriving from `vault.pay()` to the
channel contract address, and refund destination on close (funder). If
refund goes to the agent G-account, unused funds escape the vault — must
check; if so, funder should be owner/vault-side address or accept and
document the leak. Evidence: channel deploy tx, vault `pay` tx funding it,
several 200s with zero per-request txs, `close()` settlement tx. Risks:
draft spec, unaudited contract, channel deploy tooling from the
one-way-channel repo, SDK pin trap. Label experimental in README.

**Option C — Smart-account vault v2 (roadmap only, days+).** Rebuild vault
as a Soroban smart account whose `__check_auth` enforces policy when the
agent signs SAC-transfer auth entries; then stock MPP/x402 clients could
pay *from the vault address* if/when the SDK accepts C-address payers with
custom auth. Not documented as supported in `@stellar/mpp` today — do not
promise for this hackathon. Mention as roadmap.

**Effort/blockers summary:** A = small, blocked only by dependency pinning
+ faucet captcha for a funded payer. B = medium, blocked by unverified
channel-contract funder/refund semantics + experimental status. C = out of
scope now.

---

## 2. EURC and USDT0 on Stellar testnet

### EURC — feasible now ✅

- **Testnet asset:** `EURC:GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO`
  (Circle testnet issuer; different from mainnet issuer
  `GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2`).
  Sources: Circle EURC contract-address list (mirrored at
  https://github.com/the-canteen-dev/context-arc/blob/HEAD/docs/developers.circle.com/stablecoins/eurc-contract-addresses.md ),
  https://stellar-split-docs.vercel.app/concepts.html ,
  https://docs.adamik.io/guides/tutorials/Stellar-Token-Enabling
- **SAC contract ID (testnet):**
  `CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ`
  — derived locally with the repo's `@stellar/stellar-sdk@17.5.0`
  (`Asset.contractId(Networks.TESTNET)`); derivation method validated by
  reproducing known IDs exactly: testnet USDC →
  `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` (matches
  README) and mainnet USDT0 SAC → `CBSJZEIO5C7KC2SF3MKSNXXJSW5G3VTNBX4ATMKUI3B2MR4JKM4R26YF`
  (matches Stellar docs). Mainnet EURC SAC derives to
  `CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV` (for reference
  only; not needed).
- **Decimals:** 7 (same as USDC) — amounts/policy math unchanged.
- **Trustlines:** every **G-account** that holds/receives EURC needs a
  trustline to the testnet issuer (owner before faucet, merchant before
  receiving `vault.pay`). The vault **C-address** holds SAC balance without
  a trustline (contract balance), same as USDC today. Agent G-account needs
  no EURC trustline (it never holds funds — that's the point).
- **Obtaining testnet EURC:** Circle faucet https://faucet.circle.com/
  (public, no account, reCAPTCHA, ~20 tokens/asset/network/2h, select
  Stellar Testnet + EURC). Captcha ⇒ **one manual user step**, cannot be
  scripted. Stellar Lab fund page also surfaces EURC trustline + faucet
  link. Do **not** rely on testnet DEX/path-payment liquidity for EURC —
  unverified and unnecessary; faucet is the honest route.
  Sources: https://faucet.circle.com/ ,
  https://developers.circle.com/stablecoins/what-is-eurc ,
  https://stellar-split-docs.vercel.app/concepts.html
- **Vault fit:** `contracts/leash-vault/src/lib.rs` takes `token: Address`
  in `__constructor` and uses SEP-41 `token::Client` — fully token-generic.
  Second asset = **deploy second vault instance** with EURC SAC, set policy,
  deposit, pay merchant; merchant verify logic is asset-agnostic except
  terms (price/currency/vault id). No contract change, no new audit surface.
  Evidence: deploy tx, deposit tx, `pay` tx in EURC, rogue overspend
  rejected in EURC. Effort ~half day including manual faucet step.
  Caveat: SAC instance for testnet EURC must exist/be initialized on-chain
  before first transfer — verify with a simulation/balance read during
  build; if the SAC isn't deployed yet, deploying the SAC for a classic
  asset is a standard permissionless step (verify at build time, don't
  assume).

### USDT0 — blocked on testnet ❌ (mainnet only)

- USDT0 (Everdawn Labs, LayerZero OFT, anchored to Ethereum USDT) went live
  on **Stellar mainnet** ~2 Sep 2026. Explicit ground rule from SDF docs:
  "**USDT0 is on Stellar mainnet only.** Anything called USDT0 on testnet is
  somebody's mock." No Stellar testnet entry in USDT0 deployments (checked
  2026-08-27 in the dev-skill reference). LayerZero endpoint exists on
  testnet, but that only enables your own test OFT tokens — not USDT0.
  Sources: https://developers.stellar.org/meetings/2026/10/01 ,
  https://github.com/stellar/stellar-dev-skill/blob/HEAD/skills/cross-chain/layerzero.md
- Mainnet identifiers (for roadmap/README honesty, **not** testnet):
  classic asset `USDT0:GATISXX6BZ6NC7IKQBY37CJD4SOZL3CYZJWXEDG6JVIY4WBS6KXJHN6Q`,
  SAC `CBSJZEIO5C7KC2SF3MKSNXXJSW5G3VTNBX4ATMKUI3B2MR4JKM4R26YF`,
  OFT `CBOWOLFSDM5PZXNFIVDMP5NZ7U2GSIHED6H6R446QOHF266XINKUMMF6`;
  issuer flags include revocable/clawback. Source:
  https://legacydocs.stellar.org/launch/usdt0 ,
  https://stellar.org/press/usdt0-goes-live-on-stellar-connecting-unified-dollar-liquidity-to-the-world-s-most-accessible-network
- Verdict: **no real testnet USDT0 payment is feasible today.** Options:
  (a) EURC as the second-asset proof (recommended), (b) clearly-labelled
  self-issued mock "USDT0" — worthless as evidence, skip, (c) mainnet
  USDT0 — real funds, out of scope without explicit user approval.
  README wording: "vault is SEP-41-generic; proven with USDC + EURC on
  testnet; USDT0 is mainnet-only so it becomes available with a mainnet
  deploy, same contract."

---

## 3. Stellar Registry

### What it is

On-chain naming/discovery for Soroban contracts + Wasms ("package manager"
for Stellar), built by The Aha Company as an SCF public good. Mainnet UI
`stellar.rgstry.xyz`, testnet UI `testnet.rgstry.xyz` (URLs noted as
temporary, Nov 2026). Contracts get names; Wasms get name + semver.
Namespaces (subregistries): `unverified/` = anyone can publish, publish
there first; own subregistry / root registry = governance (testnet: Tansu
DAO proposal; mainnet: GitHub issue in `stellar-registry/gov`, maintainer
review). CLI is the write path; site is read/browse (plus deploy-from-Wasm
in browser, which currently creates *unnamed* contracts).
Sources: https://developers.stellar.org/meetings/2026/11/12 ,
https://stellarscaffold.org/docs/registry

### Publish our vault (testnet) — feasible now ✅

Install: `stellar-registry-cli` crate (installs as `stellar registry`
plugin; `cargo binstall` recommended — `cargo install` is slow because it
embeds Stellar CLI). Commands: `publish` (upload Wasm + register),
`publish-hash` (register Wasm already on chain), `deploy` (new named
contract from registered Wasm), `register-contract` (name an existing
contract). **Always prefix `unverified/`** or it targets root registry and
needs governance. Semver is monotonic (can't publish 0.0.1 after 0.1.0).
Sources: https://developers.stellar.org/meetings/2026/11/12 ,
https://docs.rs/crate/stellar-registry-cli/0.0.12 ,
https://stellarscaffold.org/docs/quick-start

Exact next steps for Leash (no redeploy, keep current vault ID):
1. `cargo binstall stellar-registry-cli` (or cargo install).
2. Configure testnet + source account (existing testnet identity; Friendbot
   XLM covers fees/rent).
3. `stellar registry publish-hash --wasm-name unverified/leash-vault
   --binver 0.1.0 …` using existing wasm hash
   `e149964aac5f21a2b7268fb29c69febeee83fdc4e3b18b8707b32b906196e976`
   (from PHASE2-REPORT) — confirm exact flags with `--help` at build time.
4. `stellar registry register-contract` naming
   `CA5O6GDSFCIKONKGXGFPH4TBR7HZRSYCTCR3IYXV2ZL73SEJYMWB7VMO` as e.g.
   `unverified/leash-vault` (confirm name rules; contract names vs Wasm
   names are separate).
5. Verify listing on `testnet.rgstry.xyz`, screenshot/link in README.
   Indexer lag possible — data is on-chain even if UI is slow.

**Cost:** no registry fee (charging is explicitly not on their roadmap);
only network tx fees + contract rent. Testnet = free Friendbot XLM.
Mainnet = real XLM and Wasm upload is "an expensive transaction" — but
mainnet publish would also require a mainnet vault deploy first; out of
scope / user-funds decision. Note `publish-hash` avoids re-uploading Wasm
bytes where the hash already exists on that network.
Source: https://developers.stellar.org/meetings/2026/11/12

### "Verified source" badge — separate thing, not guaranteeable ⚠️

Three different concepts are easy to conflate; keep them apart in copy:
1. **Registry namespace** (`unverified/` vs root): governance/trust of the
   *name*, not source verification. Root listing needs governance review
   (who you are, why trust you) — not a hackathon-timescale guarantee.
2. **SEP-55 attested build**: GitHub Actions build with Sigstore attestation
   tying Wasm SHA-256 ↔ repo/commit/workflow. `stellar-registry/actions`
   provides reusable workflows (`registry-publish` + attested builds).
   **But** as of 12 Nov 2026: "Stellar Expert does not run its verification
   pipeline at the moment, so the attestations do not show there yet."
   Registry Q4 deliverables say verified-build (SEP-55) badges from Stellar
   Expert data now appear on Registry contract pages and SEP-58 fields are
   surfaced — timeline conflict means: try it, don't promise the badge.
   Sources: https://developers.stellar.org/meetings/2026/11/12 ,
   https://lumenloop.com/governance/stellar-registry-q4-proposed-impact-deliverables
3. **SEP-58 reproducible-build verification**: rebuild source in pinned
   environment, byte-compare Wasm hash. Newer standard (born from USDT0
   reproducibility work); verifier services (Soroscan Verify, SourceProof)
   were SCF proposals / early builds in late 2026, not a settled badge
   pipeline. Sources: https://developers.stellar.org/meetings/2026/10/08 ,
   https://lumenloop.com/funding/recILJNlrZPYfVRKn ,
   https://www.matrixcr.ai/blog/soroban-check-build-yourself

Honest plan: publish to `unverified/` on testnet now (provable, linkable);
optionally add SEP-55 attested-build GitHub Action so the attestation
exists and can be verified manually (`gh attestation verify`) even if no
badge renders; describe exactly that in README. Do not write "verified
contract" unless a badge/verifier result is actually observed.

---

## Recommended phase-6 order

1. **EURC second vault** (half day + 1 manual captcha): strongest
   evidence-per-effort; proves multi-asset with zero contract change.
2. **MPP charge dual-rail** (0.5–1 day, isolated pinned package): proves
   merchant speaks MPP; keep claim scoped to acceptance, not vault-capping.
3. **Registry testnet publish** (1–2 h): name + discoverability, link in
   README; no badge claim.
4. **MPP session vault-funded channel** (1–2 days, experimental): only if
   time remains after submission-safe state; verify funder/refund semantics
   first, label draft-spec/unaudited.
5. Roadmap text: USDT0 + smart-account payer + root registry + SEP-55/58
   badge — all blocked/external today, say so plainly.
