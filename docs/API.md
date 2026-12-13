# Leash public API (read-only, Stellar testnet)

Plain version: anyone can *look* at the demo vault's rules and
recent payments — no password, no wallet. Nobody can move money
through this API; spending needs the agent's own signature and
must pass the vault's rules. No endpoint promises yield/interest
on idle funds (see `BLEND-YIELD.md`); MPP is cancelled, not offered.

Base URL: `https://leash-xenon231techs-projects.vercel.app`

Every endpoint is **GET-only**, CORS-open (`access-control-allow-origin: *`),
needs no auth or API key, and returns only public on-chain data — no secrets,
no signing, no writes. Owner actions happen in the browser via Varial.
Responses carry `cache-control: public, s-maxage=8, stale-while-revalidate=30`
(state is cached server-side for 8 seconds). Non-GET methods get `405`.

> Honest window limit: payments come from a recent ledger window
> (~9,000 ledgers, roughly 12 hours, max 50 rows). This is **not** full
> history. Older payments live on the
> [explorer](https://stellar.expert/explorer/testnet).
> All amounts are testnet USDC (7 decimals, `amountStroops` is the raw
> integer; `amountUsdc` is the decimal string).

## `GET /api/docs`

Index of these endpoints, the current demo vault id/version, and the
window limits above.

## `GET /api/state`

Full live demo-vault state in one call — what the dashboard renders.

Key fields: `network`, `vault`, `vaultVersion`, `owner`, `balanceUsdc`,
`agents[]` (address + policy: per-tx/daily caps, spent today, approval
threshold, office hours, category caps, allowlist, status),
`pendingApprovals[]`, `merchantCategories`, v4 records
(`subscriptions`, `escrows`, `budgetLinks`, `deadman`, `multisig`,
`oracle`, `freeze`, `escrowReservedStroops`), v5 records
(`v5Available`, `topupConfig`, `minReputation`, `merchantReputation`,
`policyVersions`, `roles`, `refundRequests` — all `null`/empty with
`v5Available: false` until the demo vault runs v5), `payments[]`
(recent window), `eurcVault` (the EURC vault still runs v2, labeled),
`latestLedger`, `window`, `readAt`.

## `GET /api/policy[?agent=G…]`

All agent policies, or one agent's policy with `?agent=`.
Invalid address → `400`; agent with no policy on the demo vault → `404`.
The single-agent form also includes that agent's `freeze` state and
`policyVersions` (v5, `null` before v5).

## `GET /api/payments[?limit=1..50][&agent=G…][&merchant=G…]`

Recent payment events, newest first. `limit` is clamped to 1–50.
Each row: `kind` (`payment` or `agent-to-agent`), `txHash`, `ledger`,
`closedAt`, `agent`, `merchant`, `amountStroops`, `amountUsdc`,
`explorer`. Invalid `agent`/`merchant` → `400`. The response repeats
the `window` limits — treat totals from this endpoint as window
totals, never lifetime totals.

## `GET /api/reputation[?merchant=G…]`

Merchant reputation (vault v5): owner-set scores (0–100) and flags,
plus the vault's `minReputation`. Without `merchant`, lists every
merchant known from agent allowlists and recent payments. A `null`
record means no score was set for that merchant. Until the demo vault
runs v5, `v5Available` is `false` and no scores are shown — the API
labels this instead of inventing data. Invalid address → `400`.

## `GET /api/bazaar?q=weather`

x402 Bazaar discovery proxy (Coinbase public catalog, no key).
Stellar Bazaar listings settle on **pubnet**, so the testnet vault
cannot pay them — discovery is read-only and labeled as such.

## Errors

`400` invalid query parameter · `404` unknown agent policy ·
`405` non-GET method · `502` chain read failed (testnet RPC hiccup;
retry shortly — the dashboard does this automatically).
