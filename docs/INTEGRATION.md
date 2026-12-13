# Leash integration guide

Leash is an on-chain spending-limit vault for AI agents on Stellar.
Testnet demo: https://leash-xenon231techs-projects.vercel.app/
Contract: Soroban vault (v4), token-generic SEP-41 (USDC demo, EURC vault v2 labeled).
MPP was explored and cancelled by the owner — it is not offered.

## For agent developers

1. Owner creates a vault (dashboard owner console with Varial, formerly
   Freighter) or deploys from the uploaded WASM hash in `deployment.json`.
2. Owner deposits testnet USDC and sets a policy per agent:
   per-tx cap, daily cap, merchant allowlist, expiry, optional approval
   threshold, office hours (UTC), per-category daily caps.
3. Agent pays a merchant API over x402: on a 402 challenge with Leash
   terms, the agent calls `vault.pay(agent, merchant, amount)` and
   retries with the tx hash. The merchant verifies the vault `pay`
   event on-chain (amount, merchant, freshness, single redemption).
4. Above the approval threshold the agent calls `request_payment`
   instead; the owner approves/rejects in the inbox. Caps are
   re-checked at approval time. Pending requests do not reserve budget.

SDK (`sdk/`, `@leash/agent`, local publish-ready, not published):
`LeashClient` reads live state and builds unsigned transactions —
signing always stays in your wallet/signer. v4 additions:
`getV4State()`, `buildV4Tx()`, `buildSetFreezeConfigTx()`,
`buildSetUsdCapsTx()`, `buildCreateSubscriptionTx()`, `buildEscrowHoldTx()`.

CLI (`cli/`, read-only): `leash status|policy|spend|templates|csv|v4`.

Policy templates (`templates/`): research, trading-data, content.

## Vault v4 safeguards

- **Auto-freeze**: per-agent velocity rule (max payments per window).
  Tripping it freezes the agent on-chain; that call succeeds but moves
  no funds and emits no `pay` event. Owner `unfreeze` reinstates.
- **USD caps**: per-agent per-tx/daily USD caps valued via a SEP-40
  oracle (demo: Reflector CEX testnet
  `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63`,
  `Other("USDC")`, 14 decimals). Fail-closed on missing/stale (>30 min)
  price. Daily USD spend is valued at the current price (approximation).
  Note: ticker prices are not issuer-bound; review for mainnet.
- **Multi-sig**: owner plus ALL listed co-signers must authorize
  sensitive owner actions (N-of-N; threshold must equal signer count).
- **Dead-man switch**: owner sets a backup address + inactivity window;
  owner actions refresh the heartbeat. After lapse anyone can trigger
  the full balance to the backup. Triggering also clears escrow reserve.
- **Subscriptions**: owner-created recurring payments; anyone can
  execute when due (keeper-friendly). Every execution re-checks the
  full agent policy. Missed intervals are skipped, not back-charged.
- **Escrow**: agent holds funds (budgets counted at hold, funds reserved
  in vault, not spendable/withdrawable). Owner releases anytime, anyone
  after `release_after`; owner refunds anytime, anyone after expiry.
  Release emits the standard `pay` event for merchant verification.
- **One-time budget links**: owner creates a fixed-amount link to a
  merchant; only the SHA-256 hash of the secret code is stored.
  Redeeming once pays the merchant under the agent's policy; replay,
  wrong code and expiry are rejected.

## For merchant APIs

Use `server/` as the reference: stock x402 exact scheme for ordinary
wallets plus the Leash vault rail. Verify the `pay` event topics
(`pay`, agent, merchant) and amount, enforce freshness and single
redemption, then serve. Never trust a client-supplied amount.

x402 Bazaar discovery is integrated read-only in the dashboard
(`/api/bazaar`, Coinbase public discovery). Stellar Bazaar listings
settle on **pubnet** only, so the testnet vault cannot pay them yet;
merchants outside an agent's allowlist are flagged in the UI.

## Dashboard / PWA / status

The dashboard is installable (PWA manifest + service worker; live API
is network-first, never stale-served as fresh). Budget alerts are
local device notifications only — there is no push server and no
claim of server push. Analytics are computed client-side from real
pay events; the runway forecast is a labeled estimate. UI language
EN/ID toggle covers key headings/navigation; light/dark theme toggle
persists locally. Live status: dashboard `#status` section.

## Honest limits

Testnet only; no mainnet deploy. Internal security review only
(`docs/SECURITY-AUDIT.md`) — never claim an external audit. EURC vault
still runs v2. Activity/analytics window is bounded by RPC event
retention (~12h). Passkey owner signup is documented, not proven;
sponsored fees were proven in phase 7. See `PHASE8-REPORT.md`.
