# Leash phase 8 report (13 Dec 2026)

Vault **v4** `CD7C5KAMUDWVBZ524IPFFIGQDJNXO4FZLA5LIEFCWILQC7OKIJBCBM7W`
(WASM `d54e7b08…`, 54,234 bytes) deployed on Stellar testnet,
superseding v3. Proof record: `deployment-v4.json`, reproduce with
`node scripts/prove-phase8-contract.mjs` (RESUME=1 to reuse the demo
vault). Dashboard redeployed:
https://leash-xenon231techs-projects.vercel.app/ (`/`, `/api/state`,
`/api/bazaar`, manifest, service worker, icon all verified 200;
state reports vaultVersion 4 with live v4 records).

Tests: contract **55/55** (7 new v4 tests), server+SDK+CLI suites
green, owner-console + wallet-connect browser harnesses ALL PASS,
screenshots 390px/1280px (hero, menu, analytics, Bazaar, owner
console, status, light theme + Indonesian) with zero horizontal
overflow — `scripts/screenshot-phase8.mjs`.

## Per item

1. **Auto-freeze — done, proven.** Per-agent velocity config
   (max count / window / freeze duration). The pay that would exceed
   the count freezes the agent on-chain and moves no funds (a failed
   tx would roll back the freeze, so it succeeds as a freeze);
   later pays revert `Frozen`; owner `unfreeze` resets. Proof txs in
   `deployment-v4.json` (`freeze.*`, frozen-until verified, merchant
   balance unchanged on trip).
2. **USD caps via oracle — done, proven.** Reflector SEP-40 testnet
   oracle `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63`
   (base USD, 14 decimals). Per-agent USD per-tx/daily caps; $0.06 cap
   rejected a 0.10 USDC pay for both agents (`UsdCapExceeded`), pay
   within cap succeeded. Honest limits: price keyed by ticker
   `Other("USDC")` (the SAC address returns null on this oracle), so
   it is not issuer-bound; stale (>30 min) or missing prices fail
   closed; daily USD spend is valued at the current price.
3. **Multi-sig owner — done (N-of-N), proven.** Owner + **all**
   co-signers must authorize sensitive owner actions. Throwaway-vault
   proof: owner-only withdraw **failed on-chain**
   (`c89400f1…`) without the co-signer signature. General M-of-N is
   not claimed; threshold must equal signer count (max 8).
4. **Dead-man switch — done, proven.** Backup + inactivity window
   (min 60s); owner actions refresh the heartbeat; anyone triggers
   after lapse. Demo vault armed at 30 days (early trigger rejected
   `DeadmanNotDue`); throwaway vault triggered after 65s, backup
   received the full 0.1 USDC. Note: triggering sends the whole
   balance including escrow-reserved funds.
5. **Subscriptions — done, proven.** Owner-created recurring
   payments, anyone executes when due, full policy re-check
   (approval threshold bypassed by design — owner created it),
   missed intervals skipped, owner cancel. Executed 0.05 on testnet;
   second execute rejected `SubscriptionNotDue`.
6. **Escrow — done, proven.** Agent holds (budgets counted at hold,
   funds reserved and unspendable), owner releases anytime / anyone
   after `release_after`, owner refunds anytime / anyone after
   expiry. Hold→release and hold→refund both proven; reserve
   returned to 0.
7. **x402 Bazaar discovery — done, real catalog, read-only.**
   `/api/bazaar` proxies Coinbase's public discovery search
   (no API key); dashboard flags listings allowlisted /
   not-allowlisted against the agents' live allowlists. Honest
   limit: Stellar Bazaar listings settle on **pubnet** (testnet
   search returns none), so this testnet vault cannot pay them —
   labeled on the page. No fixture data.
8. **One-time budget links — done, proven.** Owner creates a fixed
   amount to a merchant under an agent's policy; only the SHA-256
   hash of the secret is on-chain; redeem once before expiry with
   full policy checks. Wrong code (`InvalidCode`), redeem, and
   replay (`BudgetLinkRedeemed`) all proven. Dashboard generates the
   secret in-browser and shows it once.
9. **Analytics + forecast alerts — done.** Browser-computed charts
   (by day/agent/merchant) from real pay events, today-vs-caps,
   runway forecast labeled as estimate. Budget alerts are **local
   device notifications** only.
10. **PWA — done installable; push honest-partial.** Manifest +
    service worker (app shell cached, `/api/` network-only), install
    prompt button when the browser offers it. **No server push**
    (no VAPID/push backend) — alerts fire locally while the app is
    installed/open. Not claimed as web push.
11. **Indonesian i18n + light/dark — done (key UI).** EN/ID toggle
    covers navigation, section titles and key copy (not every
    string — labeled honestly); light/dark toggle; both persist.
12. **Status + guides — done.** Live status section (network, vault,
    ledger, agents/frozen, approvals, escrow reserved, oracle,
    multisig, dead-man, subscriptions) and guides section linking
    `docs/INTEGRATION.md` (agent/merchant/owner integration, v4
    safeguards, honest limits).

## Kept working

Own-vault creation now deploys the v4 WASM; demo/my-vault labeling
and non-owner guards unchanged; multi-agent policies, approval
inbox, office hours, category budgets unchanged; EURC vault remains
v2 and labeled. SDK gained `getV4State`/v4 tx builders; CLI gained
`leash v4`. MPP remains cancelled and unclaimed.

## Honest gaps

- Real Varial/Mises signing of the new v4 owner actions is untested
  (mock harness + identical owner-core paths only); owner should
  test one v4 action on their phone.
- CI workflow still cannot be pushed (GitHub integration permission);
  Stellar Registry not published; no verified-source badge claimed.
- Bazaar payment from Leash needs mainnet; discovery only here.
- i18n covers key UI strings, not the full page.
- v4 contract has not had a fresh internal security review pass
  (v2 review in `docs/SECURITY-AUDIT.md`); required before mainnet.
