# Passkey owner signup + sponsored fees — feasibility (phase 7)

**Date:** 13 December 2026 · **Testnet only** · No real passkey was
enrolled and no user credential was used for this document. Sponsored
fees were **proven on testnet** (tx below); passkey signup is a
**buildable plan with named blockers**, not a proof.

## TL;DR

| Feature | Verdict |
|---|---|
| Sponsored fees for agent `pay()` (agent holds no fee XLM) | **Proven on testnet** via fee-bump envelope. Agent paid 0.01 USDC from the vault; sponsor paid the 9,131-stroop fee; agent XLM balance unchanged. |
| Sponsored fees for a passkey smart-account owner | Fee-bump alone **cannot** do it (contract accounts can't sign inner envelopes). Needs a **relayer** (OpenZeppelin Channels managed service, or self-hosted OZ Relayer) where the relayer's G-account is source + fee payer and the user signs only auth entries. |
| Passkey owner signup | **Buildable** with Smart Account Kit + OpenZeppelin Smart Account contracts. The Leash vault needs **no contract change**: `owner` is already a generic `Address`, so a passkey smart account (a `C…` contract) can be the owner today. Blocked here only by things this environment must not do: a real WebAuthn ceremony with a user authenticator, and a relayer API key. |

## 1. Sponsored fees — proven

Prototype: [`docs/prototype/fee-bump-sponsored-pay.mjs`](prototype/fee-bump-sponsored-pay.mjs)
(hard-guarded to testnet, simulates before submitting, uses the
existing demo identities). Evidence:
[`docs/prototype/fee-bump-proof.json`](prototype/fee-bump-proof.json).

- **Tx:** [`bd01aa688424fed5c9fb71825b35841517f5dfe462575b0ec5a33b366123e47f`](https://stellar.expert/explorer/testnet/tx/bd01aa688424fed5c9fb71825b35841517f5dfe462575b0ec5a33b366123e47f)
- Inner tx: agent A (`GDG74Q…YBTU2M`, source account, sequence
  consumed) calls `vault.pay(agent, merchant, 0.01 USDC)` and signs it.
  Declared inner fee 13,988 stroops (inclusion 100 + resource 13,888).
- Outer fee-bump envelope: owner (`GDOEW2…NEKV`) is fee source, signs
  only the envelope. Declared 14,088 stroops; **fee actually charged
  9,131 stroops (0.0009131 XLM)**, refund of unused resource fee
  included.
- Horizon confirms `fee_account = owner`, `source_account = agent`.
  Agent XLM: 9995.7800377 → 9995.7800377 (**unchanged**). Sponsor XLM:
  −0.0009131 exactly. Merchant USDC: +0.01.

Why it works: a fee-bump transaction (CAP-15) wraps a fully signed
inner transaction in an outer envelope whose fee account pays instead
of the inner source, without re-signing the inner transaction
([Stellar docs: fee sponsorship](https://developers.stellar.org/docs/build/guides/transactions/fee-sponsorship)).
The sponsor's signature authorizes *paying*, never the inner
operations; the agent's signature authorizes the payment, never the
sponsor's funds.

### What this does and doesn't prove

- ✅ An agent with a G-account can pay from the vault while someone
  else pays network fees — the "agent needs XLM for gas" friction is
  removable today, no contract change, no third-party service.
- ⚠️ Our agent still *held* XLM (balance unchanged is the proof of
  sponsorship). A zero-XLM agent account as inner source was **not**
  tested; the account must exist on-ledger (base reserve) either way.
  Test before claiming "agents need no XLM at all." Account creation
  itself can be covered with sponsored reserves (0.5 XLM per reserve).
- ⚠️ The sponsor here was the owner key signing locally. A production
  sponsor **endpoint** (agent POSTs signed inner XDR, server wraps +
  submits) is an abuse surface and needs rails before it ships:
  only wrap inner txs that call `pay` on the pinned vault contract
  with the agent as source; cap declared inner fee/resource limits
  server-side (a malicious client can declare huge resources and
  drain the sponsor); refuse sponsor == source; refuse already-bumped
  envelopes; rate-limit per agent; pin network passphrase per
  environment; short inner-tx timeouts. Budget the sponsor account
  like a hot wallet with a hard daily fee cap and alerts.
- ℹ️ Fee per sponsored pay at testnet prices: ~0.0009 XLM. Mainnet
  resource fees vary with network load/surge; the sponsor model must
  price that in rather than hard-coding this number.

## 2. Passkey owner — how it would work

Background, from current Stellar docs
([Smart wallets](https://developers.stellar.org/docs/build/guides/contract-accounts/smart-wallets),
updated 2026-12-09): smart wallets are contract accounts that enforce
authorization in `__check_auth` instead of a single secret key.
Passkeys are WebAuthn credentials; authenticators sign with
secp256r1 (P-256), which Stellar verifies natively on-chain since
Protocol 21. Two TypeScript SDKs exist and are **not** drop-in
compatible:

- **Smart Account Kit** (`github.com/stellar/smart-account-kit`) —
  deploys/drives **OpenZeppelin Smart Account** contracts: context
  rules + signers (passkey WebAuthn, Ed25519, policy) + policies
  (threshold multisig, spending limits). This is the one the official
  guestbook tutorial uses.
- **Passkey Kit** (`github.com/stellar/passkey-kit`) — its own wallet
  contract, flat signer map. Stellar docs note its wallet contract
  and SDKs **have not been independently audited** — review before
  guarding real value.

OpenZeppelin's Stellar contracts (including smart accounts) are
described by SDF/OZ as audited, with the caveats in OZ's own
get-started page: pin exact versions, don't use anything older than
0.7.3 (advisory), the **v0.8.0 smart-account auth digest changed** so
the signing client must support the deployed version (Smart Account
Kit support for v0.7.3/v0.8.0 was still in review in the OZ
agent-wallet walkthrough), examples are starting points not
production deployments, and client SDKs may be unaudited even when
contracts are
([OZ docs](https://docs.openzeppelin.com/stellar-contracts/get-started),
[OZ agent wallet](https://docs.openzeppelin.com/stellar-contracts/accounts/agent-wallet)).

### Why Leash is already shaped for this

The vault's `owner`, `agent`, and `merchant` are generic Soroban
`Address` values and every privileged call uses `require_auth()`. A
passkey smart account is just an address whose `__check_auth`
verifies a WebAuthn assertion. So:

- **Owner = passkey smart account** works with the v2 contract as-is:
  deploy the vault with `owner = <smart account C… address>`, then
  `deposit`/`set_policy`/`revoke`/`withdraw` are authorized by
  passkey assertion instead of a Varial (formerly Freighter) G-key
  signature. This also fixes audit finding M3 partially: the smart
  account can have multiple signers (second passkey, Ed25519 backup,
  threshold policy) even though the vault itself has no rotation.
- **Agent = passkey** makes no sense (agents are autonomous server
  processes; nobody taps Touch ID per API call). Agents stay Ed25519
  G-keys, or optionally become OZ smart accounts with an Ed25519
  session signer + spending-limit policy — but note that overlaps
  Leash's own policy engine; pick one enforcement layer per agent to
  avoid double accounting confusion.
- **Merchant** can already be any address; nothing changes.

### Buildable prototype plan (dashboard, testnet)

1. Add Smart Account Kit to the dashboard (browser bundle; keep the
   vendored-SDK, no-CDN discipline). Configure with testnet RPC,
   testnet passphrase, the OZ account `accountWasmHash`, and the
   shared `webauthnVerifierAddress` for testnet (values from the
   kit/tutorial deployment — pin and record them, don't fetch at
   runtime).
2. Server route (e.g. `/api/send`) proxies submissions to the
   OpenZeppelin Channels testnet relayer
   (`https://channels.openzeppelin.com/testnet`) adding the API key
   server-side; the key must never reach the browser. Launchtube is
   retired — do not build on it.
3. Signup flow: `createWallet()` (WebAuthn registration ceremony →
   deploys the user's smart account) → `connectWallet()` for return
   visits (credential→address lookup via the kit's indexer client;
   default is Mercury's hosted indexer — a third-party dependency to
   disclose, or self-host).
4. "Create your own vault" flow then deploys a Leash vault with
   `owner = smart account address`; deposit pulls USDC from the smart
   account (it must first be funded with testnet USDC; the SAC
   `transfer` auth is satisfied via `__check_auth`).
5. Owner actions (`set_policy`/`revoke`/`withdraw`) sign auth entries
   with a WebAuthn assertion (`signAndSubmit()`); the relayer's
   channel account is transaction source and pays fees — this is
   where sponsored fees for passkey owners come from, since fee-bump
   alone can't cover a contract account.
6. Recovery UX before any mainnet thought: enroll a second passkey
   and/or an Ed25519 backup signer under a threshold context rule at
   signup; explain that losing all signers = losing the vault owner
   (v2 has no rotation — audit M3).
7. Keep Varial G-account flow as the fallback; label clearly which
   owner type a vault has. Never mix: a vault's owner is fixed at
   deploy.

### Blockers / why it wasn't proven here

- **WebAuthn needs a real browser + authenticator + user presence**
  (`navigator.credentials`, platform passkey or hardware key, RP ID
  bound to the dashboard domain). This workstream is explicitly
  forbidden from enrolling a real passkey with user credentials, and
  a headless VM has no authenticator to enroll. Any "proof" without
  that ceremony would be fake.
- **Relayer API key:** Channels testnet keys are generated through a
  web flow (`channels.openzeppelin.com/testnet/gen`) and must be held
  server-side. No key was created for this document.
- **Version pinning risk:** OZ smart-account v0.8.0 changed the auth
  digest; client/kit compatibility must be verified against the exact
  deployed wasm hash before building UX on it.
- **Indexer dependency** for credential→address lookup on return
  visits (hosted Mercury indexer by default).
- **Audit status asymmetry:** OZ contracts audited; Passkey Kit
  explicitly not; Smart Account Kit client-side trust must be
  reviewed like any signing client.

None of these are fundamental. With a user present for one WebAuthn
ceremony on the dashboard domain + a Channels testnet key, the plan
above is a normal integration task. Until that proof exists, README
must not claim passkey signup.

## 3. Fee sponsorship options compared (for Leash)

| Approach | Covers agent G-account pay | Covers passkey owner (C-account) | Operate | Notes |
|---|---|---|---|---|
| Fee-bump envelope | ✅ proven above | ❌ contract account can't sign inner tx | one funded sponsor G-account | Simplest; abuse rails required if exposed as an endpoint |
| Sponsored reserves | account creation/trustlines only | ❌ doesn't cover contract storage | funded sponsor | 0.5 XLM/reserve, revocable; complements fee-bump for agent onboarding |
| Relayer (OZ Channels managed) | ✅ | ✅ relayer is source + fee payer | nothing (API key); fair-use terms | Current SDF recommendation for managed sponsorship; third-party dependency + key custody server-side |
| Relayer (self-hosted OZ Relayer + Channels plugin) | ✅ | ✅ | relayer infra + funded channel accounts | Open source (AGPL-3.0); you control signer (keystore/KMS/Turnkey) and fee policy |

Recommended sequencing: fee-bump sponsorship for agents first
(proven, self-contained), Channels relayer when passkey owner ships,
self-hosted relayer only if volume/terms justify operating it.

## 4. Suggested README wording (exact, for the integrator)

> **Sponsored fees (testnet, proven):** an agent can pay from the
> vault while a sponsor account pays the network fee, via a fee-bump
> envelope — the agent signs the payment, the sponsor signs only the
> fee. Proof tx `bd01aa68…` (agent XLM unchanged, sponsor charged
> 0.0009131 XLM). See `docs/PASSKEY-SPONSORED-FEES.md`.
>
> **Passkey owner signup: planned, not live.** The vault owner is a
> generic address, so a passkey smart account (OpenZeppelin Smart
> Account via Smart Account Kit) can own a vault with no contract
> change; fees for contract accounts need a relayer (OpenZeppelin
> Channels), not a fee-bump. Design and blockers are documented in
> `docs/PASSKEY-SPONSORED-FEES.md`. Today the owner console signs
> with Varial.
