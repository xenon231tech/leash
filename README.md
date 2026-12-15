# Leash

**Put your AI agents on a leash.**

Leash is like giving a robot a weekly allowance: it can only spend
up to a limit you set, only at shops you approve, and you can take
the allowance away at any time — the rules are enforced by a smart
contract, so the robot cannot talk its way around them.

In technical terms: on-chain spending limits for AI agents that pay for APIs in USDC over
[x402](https://www.x402.org/) on Stellar. One vault, many agents —
each agent gets its own policy — caps, merchant allowlist, office
hours, category budgets, and an owner-approval threshold for large
payments. Connect Varial (formerly Freighter) and **create your own
vault** from the dashboard; the public tiles show a clearly labeled
demo vault. Live on **Stellar testnet**.

- **Website (live dashboard):** https://leash-xenon231techs-projects.vercel.app/
- **Repository:** https://github.com/xenon231tech/leash
- Tests: `npm run test:server` (8) and `npm run test:contract` (68 Rust) — run locally; the GitHub Actions workflow (`.github/workflows/ci.yml`) is in the repo but not yet enabled on GitHub (workflow permission pending).

## The problem, in plain words

An AI agent with an x402 client and a funded key can spend until the
balance is gone. Today's spending caps live in the agent's own code
(client-side `spendControls`) — a prompt-injected or buggy agent can
ignore them, and a compromised agent key puts the whole balance at
risk.

## How it works

1. **Owner** funds one Leash vault (Soroban contract) with USDC and
   sets a policy **per agent**: per-transaction cap, daily cap,
   expiry, merchant allowlist, instant revoke. Policies, daily
   counters, and revocation are tracked per agent address, so agents
   sharing a vault cannot affect each other's allowance — revoking
   one never stops the others. The contract keeps an on-chain agent
   registry (`get_agents` / `get_all_policies`, max 64 agents).
2. **Each agent** holds its own key. The merchant API returns a standard
   x402 `402` challenge plus Leash terms (`x-leash-terms` header). The
   agent settles by calling `vault.pay(agent, merchant, amount)` —
   the contract checks every policy rule on-chain before any token
   moves — then retries with the tx hash in `x-leash-payment`.
3. **Merchant** verifies the vault's `pay` event on-chain before
   serving: exact amount, exact merchant, fresh proof (≤10 min),
   single redemption (persistent replay guard); the pay event names
   the agent that paid, and merchants can optionally restrict which
   agents they accept. Normal wallets can
   still pay the same endpoint with the stock x402 exact scheme
   through a facilitator.

No agent ever holds the owner's funds or can exceed its own policy,
even if its key is compromised. The owner can revoke any single
agent in one transaction.

```
Owner ──deposit USDC──▶ ┌─────────────┐ ◀──set_policy / revoke── Owner
                        │ Leash vault │     (one policy per agent:
Agents A/B/… ─pay()───▶ │  (Soroban)  │      caps, allowlist, expiry)
  │                     └──────┬──────┘
  │ 402 + x-leash-terms        │ USDC transfer + pay event
  ▼                            ▼
Merchant API ──verify pay event on-chain──▶ serve resource (200)
Normal wallet ──stock x402 exact via facilitator──▶ same endpoint
```

## Who is it for?

Anyone giving an AI agent a budget: developers running autonomous
agents that buy data/compute per call, teams that want a hard cap and
an audit trail (every payment is an on-chain event), and API sellers
who want agent customers without trusting agent-side limits.

## Try it (one-command demo)

Prereqs: Node ≥ 22. (Rust + stellar-cli only needed to rebuild the
contract.) **No accounts, keys, or setup needed**: on a fresh clone
the demo creates ephemeral testnet accounts, funds them via
friendbot, acquires test USDC, and deploys its own vault from the
already-uploaded public WASM hash, then runs the full scenario.
(Maintainer checkouts with local keys in `~/.config/stellar-allowance/`
run against the shared demo vault instead; force fresh mode with
`LEASH_DEMO_FRESH=1 npm run demo`.)

```bash
npm install
npm run demo
```

The rogue-agent demo runs end to end on testnet with real
transactions — one vault, **two agents with different leashes**
(price 0.05 USDC; agent A per-tx 0.10 / daily 5.00, agent B
per-tx 0.25 / daily 1.00; amounts chosen so reruns never hit a
daily cap):

1. Owner tops up the vault if needed, sets both policies.
2. Agent A buys the paid API through the vault → `200`.
3. Agent B buys the same API → `200` (server names B from the
   pay event).
4. B pays the merchant 0.20 directly — inside B's cap, above A's:
   caps are per-agent, not per-vault.
5. Rogue A tries to pay 0.50 in one go → contract rejects
   (`PerTxCapExceeded`); the doomed tx is submitted and fails
   on-chain, no funds move.
6. Owner revokes agent A only. A tries to buy → rejected
   (`Revoked`). B buys again → `200`.
7. Owner re-enables A with a fresh policy; A buys → `200`.
8. Replay of A's first payment hash → `402 tx already redeemed`.

Dashboard (live testnet data, owner console via Varial (formerly Freighter; [Chrome Web Store](https://chromewebstore.google.com/detail/bcacfldlkkdogcmkkibnjlakofdplcbk))) is deployed at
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
npm run test:server     # 8 tests: verify/replay/expiry/wrong-amount/multi-agent/…
npm run test:contract   # 68 Rust unit tests (policy, multi-agent, v3 rules, v4 safeguards, v5 features)
```

## Live test deployment (advanced details)

- **Vault v5 (current demo)**: `CAJCXQB7T7GEUB7FHG36JEVVQJAJJSVD3U7OMFL6QQJ4MTT2TA5WLGII`
  ([explorer](https://stellar.expert/explorer/testnet/contract/CAJCXQB7T7GEUB7FHG36JEVVQJAJJSVD3U7OMFL6QQJ4MTT2TA5WLGII))
  — current version: phase 9 features (agent-to-agent payments,
  auto top-up, policy history/rollback, team roles, merchant
  reputation, refund requests) on top of the phase 8 safeguards
  (auto-freeze, USD oracle caps, multisig, dead-man, subscriptions,
  escrow, budget links) and v3 rules; proof record
  `deployment-v5.json`, summary
  [PHASE9-REPORT.md](./PHASE9-REPORT.md). Supersedes vault v4
  `CD7C5KAMUDWVBZ524IPFFIGQDJNXO4FZLA5LIEFCWILQC7OKIJBCBM7W`.
- Vault v2 (multi-agent, historical): `CCS7PRHWIE3DZEV5YA352AUQITRUTF2DBDG776FJX7MOISPDOX7Q7Z7D`
  ([explorer](https://stellar.expert/explorer/testnet/contract/CCS7PRHWIE3DZEV5YA352AUQITRUTF2DBDG776FJX7MOISPDOX7Q7Z7D))
  — agents A `GDG74QDZXYPBAT67YBKK7VDHYGTEZBSIWDWKWZKTLFT4OZ6G76YBTU2M`
  (0.10/5.00) and B `GCLTJ6C67SGSCJGQZRTYL2MJG4Z7ZDG3JJZCA734QJVQAXPUWXTATG3L`
  (0.25/1.00). Supersedes the single-agent v1 vault
  `CA5O6GDSFCIKONKGXGFPH4TBR7HZRSYCTCR3IYXV2ZL73SEJYMWB7VMO`.
- Token: testnet USDC `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`
- Sample transactions (vault v2 demo):
  [`b322799f…`](https://stellar.expert/explorer/testnet/tx/b322799f80c068cec308e246544b1d64640d03e9a5049ea1e63e7a792b8259f5)
  (agent A buys API),
  [`eeccad31…`](https://stellar.expert/explorer/testnet/tx/eeccad318cd48f35784bfaf26de64ce0dc7bcedfa2a00e6ca9c98f69a5b843d3)
  (agent B buys API),
  [`572958c8…`](https://stellar.expert/explorer/testnet/tx/572958c8762e5f2f3b27b096e2e777084fc85e0cfba22913b5494f5521af042c)
  (B pays 0.20, above A's cap),
  [`cf32fb90…`](https://stellar.expert/explorer/testnet/tx/cf32fb90199461bb0ebcc2843a751e83e1678a2b280e3f1fe6f41d14f5fcdb89)
  (rogue A overspend, failed on-chain),
  [`fed4d283…`](https://stellar.expert/explorer/testnet/tx/fed4d283f630ca9977703077b436c382813c1fbc13690e597479364e078d5371)
  (owner revokes A only),
  [`96f380cf…`](https://stellar.expert/explorer/testnet/tx/96f380cf440f0f7fe5c398d05d5ebe8d212601eb1ec410c5cebf47714d8cbe7e)
  (B still pays after A's revoke)
- Stock x402 proof (phase 1): agent paid Stellar's demo endpoint,
  settlement
  [`fedd3bd0…`](https://stellar.expert/explorer/testnet/tx/fedd3bd0b739c7a4c0f3805e83be605a06249f1c80355d7cfbc495e2f27c9dcf)

- Second asset — **EURC vault** (same token-generic contract, second
  instance): `CCAABMKS2JNKRESVGUGJC4FKQVZ3Q45MUHYVMCF33QMUHR2ZE74AF6FD`
  ([explorer](https://stellar.expert/explorer/testnet/contract/CCAABMKS2JNKRESVGUGJC4FKQVZ3Q45MUHYVMCF33QMUHR2ZE74AF6FD)),
  token EURC SAC `CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ`
  (`EURC:GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO`).
  Real EURC payment under policy:
  [`8b0954a2…`](https://stellar.expert/explorer/testnet/tx/8b0954a2677256feba4df3d24504d7171d10bb9709e179053a7b59fc22dd8a07)
  (0.0005 EURC, agent A → merchant; over-cap attempt rejected
  `PerTxCapExceeded`). Amounts are micro because testnet EURC
  liquidity is nearly empty (USDC/EURC pool held 0.0044109 EURC total
  when checked); EURC was acquired without a captcha via an
  XLM→USDC→EURC path payment
  ([`b1304c6e…`](https://stellar.expert/explorer/testnet/tx/b1304c6e6bb5b03062af2db4fa13a1983b288e28f883d6f552f9a59ae8caca5d)).
  Reproduce with `node scripts/eurc-vault.mjs`; record in
  `deployment-eurc.json`. The dashboard `/api/state` also reports the
  EURC vault live.
- **USDT0** is mainnet-only on Stellar (no real testnet USDT0 exists),
  so it becomes available with a mainnet deploy of the same
  token-generic contract — roadmap, not a testnet claim.
- **MPP:** cancelled by the owner (2026-12-13) — not executed, not
  claimed. Research notes remain in
  [MPP-ASSET-RESEARCH.md](./MPP-ASSET-RESEARCH.md); live rails are
  x402 exact + Leash vault.

See [SPIKE-REPORT.md](./SPIKE-REPORT.md),
[PHASE2-REPORT.md](./PHASE2-REPORT.md),
[PHASE6A-REPORT.md](./PHASE6A-REPORT.md) (multi-agent v2), and
[PHASE6-REPORT.md](./PHASE6-REPORT.md) (phase 6 summary) for full
evidence. Phase 7 is summarized in [PHASE7-REPORT.md](./PHASE7-REPORT.md);
phase 8 in [PHASE8-REPORT.md](./PHASE8-REPORT.md). Queued next phase
(9) is listed in [BACKLOG.md](./BACKLOG.md).


## What was added in phase 7

- **Create your own vault** — connected Varial wallet deploys its own
  vault (now v5 WASM) from the uploaded WASM hash and becomes owner; demo vs
  my-vault context is labeled, non-owner demo actions are blocked
  pre-sign with a clear message. Proof:
  `deployment-own-vault-proof.json`.
- **Owner approval threshold** — payments above the threshold revert
  `ApprovalRequired`; the agent files `request_payment`, the owner
  approves/rejects from the approval inbox, and approval re-checks
  every policy rule at execution. No budget reservation while pending.
- **Office hours** — per-agent UTC hour window (wraps midnight).
- **Category budgets** — owner maps merchants to categories; per-agent
  daily caps per category; uncategorized merchants are rejected when
  caps are configured.
- **Notifications** (`notify/`) — HMAC-signed webhooks + Telegram-ready
  sender (your own bot token via env; none bundled).
- **Templates, SDK, CLI, CSV** — policy presets, `@leash/agent` local
  package, read-only CLI, payments CSV export (bounded ~12h RPC window).
- **Sponsored fees (testnet, proven)** — fee-bump proof tx
  `bd01aa68…`; agent XLM unchanged. **Passkey owner signup: planned,
  not live** (see `docs/PASSKEY-SPONSORED-FEES.md`).
- **Security** — internally reviewed, not externally audited; findings
  and fuzz/property results in `docs/SECURITY-AUDIT.md` (v2 snapshot;
  v3 re-audit required).
- **Mainnet: not deployed.** Do not send real funds to any Leash vault
  until the checklist in `docs/MAINNET-READINESS.md` is cleared.

## What was added in phase 8

- **Auto-freeze** — per-agent velocity rule; the pay that would exceed
  it freezes the agent on-chain and moves no funds; owner unfreezes.
- **USD caps via oracle** — per-agent USD per-tx/daily caps priced by
  the Reflector SEP-40 testnet oracle
  (`CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63`,
  ticker `Other("USDC")` — ticker-based, not issuer-bound; stale or
  missing prices fail closed).
- **Multi-sig owner** — owner + **all** co-signers (N-of-N) must
  authorize sensitive owner actions; general M-of-N is not claimed.
- **Dead-man switch** — backup address receives the full balance if
  the owner is inactive past the configured window.
- **Subscriptions, escrow, budget links** — recurring policy-checked
  payments; hold/release/refund with reserved funds; one-time
  secret-code payment links (only the SHA-256 hash goes on-chain).
- **Dashboard** — spend analytics charts + runway forecast, x402
  Bazaar discovery (live Coinbase catalog; Stellar listings are
  **pubnet**, so discovery is read-only from this testnet vault and
  non-allowlisted merchants are flagged), status section,
  integration guides (`docs/INTEGRATION.md`), Indonesian UI toggle
  (key UI strings), light/dark toggle, installable PWA with
  **local device budget alerts** (no push server / no server push).
- All v4 features proven on testnet: `deployment-v4.json` +
  `scripts/prove-phase8-contract.mjs`.

## What was added in phase 9

Everyday version first; contract names are in the integration guide
(`docs/INTEGRATION.md`, "Vault v5").

- **Robots can pay each other** — agent-to-agent payments, still
  under the paying agent's caps and approved list.
- **Automatic allowance top-up** — the owner approves a limited
  pull from their own wallet (like a direct-debit limit with a
  lifetime cap); a due top-up can then be triggered by anyone.
- **Undo a rule change** — old policies are saved as versions;
  the owner can roll back to an earlier one.
- **Team roles** — Admin / Watcher / Viewer. Watcher and Viewer
  can look but cannot change anything on-chain.
- **Shop reputation scores** — owner-set 0–100 scores with a
  minimum-score block and a flag option. A score is a warning
  aid, not a guarantee; unrated does not mean safe.
- **Ask for a refund** — refund requests that move no money until
  approved; reject/cancel paths included.
- **Try rules before applying them** — offline what-if replay in
  the SDK (`simulatePolicy`) and CLI (`leash simulate`), with its
  limits labeled (caps/approved-list/expiry/revoke only).
- **Bookkeeping export** — payments grouped by agent/shop/month
  as CSV/JSON (`leash report`). Token-face amounts, not tax advice.
- **Allowance for people, not just robots** — `kids-weekly` and
  `employee-expenses` templates.
- **Public read-only API** — anyone can look, nobody can move
  money through it (`docs/API.md`).
- **Interest on idle money (Blend): researched, not integrated.**
  On testnet, Blend lends a different test dollar (BlendUSDC) than
  the one in the Leash vault (Circle USDC), and the vault has no
  Blend accounting — so no yield is promised or displayed anywhere.
  Evidence and the mainnet path: `docs/BLEND-YIELD.md`.
- Voice alerts and the v5 dashboard/contract rollout are tracked
  in `BACKLOG.md` / the phase 9 report; check `/api/state`
  `vaultVersion` for which vault version the demo currently runs.


## For hackathon judges

- **Working product (30)** — deployed multi-agent vault,
  one-command two-agent demo with real testnet txs, live-data
  dashboard listing every agent/policy, dual-rail merchant server,
  68 contract + 8 server + owner-console/wallet browser harnesses +
  SDK/CLI/notify/template tests; v5 features and v4 safeguards proven on testnet.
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

## Honest limits (what Leash does not do)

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
- Dashboard owner actions sign via Varial in the browser; the
  demo identities are script-managed testnet keys.
- Daily cap uses UTC day buckets; policy replacement resets that
  agent's daily counter (documented behavior, also how revoke is
  undone).
- Agent registry is capped at 64 agents per vault (instance
  storage); per-agent policies live in persistent storage. A
  production fleet would shard across vaults or paginate the
  registry.
- **MPP cancelled** by the owner; never claimed.
- **No yield/interest** on idle vault funds is promised or shown;
  Blend integration is blocked on testnet (asset mismatch) —
  see `docs/BLEND-YIELD.md`.
- **EURC amounts are micro** (testnet liquidity); the asset path is
  proven, the amounts are not representative. Normal testnet EURC
  amounts need the Circle faucet (captcha, manual).
- **Stellar Registry:** vault is not yet published under
  `unverified/` (registry CLI plugin not installed in our build
  environment; install attempt did not complete). No verified-source
  badge is claimed.

## Project layout (for developers)

- `contracts/leash-vault/` — Soroban multi-agent vault + per-agent policy enforcement (Rust, 68 unit tests)
- `agent/` — Leash client (`leash-client.mjs`), rogue-agent demo, stock x402 payer
- `server/` — dual-rail paid API, strict proof verification, replay store, tests
- `dashboard/` — landing + live dashboard + Varial owner console
  (shared `owner-core.js`; Stellar SDK vendored same-origin in
  `dashboard/vendor/`, pinned 17.5.0 — no CDN module splitting)
- `shared/` — read-only chain helpers (vault state, pay events)
- `sdk/` — `@leash/agent` npm SDK (local, publish-ready, not published)
- `cli/` — read-only `leash` CLI (`node cli/bin/leash.mjs status`)
- `notify/` — HMAC webhook + Telegram-ready notifications (bring your own token)
- `templates/` — research / trading-data / content agent presets + kids-weekly / employee-expenses human allowance presets
- `docs/` — integration guide, public API, Blend yield research, security audit (internal review), passkey/sponsored-fees, mainnet readiness
- `mpp/` — cancelled rail research only; not executed or claimed
- `scripts/` — testnet setup, deploy, EURC vault, flow helpers

## License

[MIT](./LICENSE)
