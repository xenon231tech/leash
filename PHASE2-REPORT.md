# Leash — Phase 2 report

Date: 2026-12-13. Network: Stellar **testnet only**. No mainnet, no
user funds, no GitHub push. All hashes below are real testnet txs.

## What shipped

1. **Agent Leash client** (`agent/leash-client.mjs`, `agent/vault.mjs`):
   GET → 402 + `x-leash-terms` → `vault.pay()` → retry with
   `x-leash-payment: <hash>` → 200. Contract errors parsed to names.
2. **Rogue-agent demo** (`agent/rogue-demo.mjs`, `npm run demo`):
   full sequence below, assertions, explorer links, rerun-safe
   (price 0.05 / per-tx 0.10 / daily 5.00 USDC; set_policy resets the
   daily counter; vault top-up only if balance < 2).
3. **Server hardening** (`server/app.mjs`, `verify.mjs`,
   `replay-store.mjs`): persistent replay guard (JSON file, atomic
   replace, survives restart), strict verification (hash format,
   tx SUCCESS, proof freshness ≤600s, vault `pay` event, exact
   merchant, exact amount), Leash terms in 402 `x-leash-terms` header
   + `GET /leash/terms` + `GET /leash/policy?agent=`. 6 unit tests
   (accept+replay, bogus/malformed/unknown, wrong amount under/over,
   wrong merchant/vault, expired proof, persistence across restart).
4. **Live dashboard** (`dashboard/`, `npm run dashboard` →
   http://localhost:4022): full landing in the design recipe (black/
   off-white bands, `#F2D24B` pills, pastel tiles, mono labels,
   safeguards marquee, comparison table, pricing cards, FAQ, giant
   "leash" wordmark, menu overlay). Hero card + activity feed read
   **live testnet data** via `/api/state` (vault balance, policy
   caps, spent today, recent `pay` events with explorer links),
   labelled testnet, refreshes every 20s. Owner console signs via
   Freighter in-browser (CDN SDK; no secrets in frontend); without
   Freighter it explains and points to the CLI demo. Mobile
   responsive.
5. **Contract polish**: events migrated to `#[contractevent]` with
   wire formats preserved (pay: topics `pay/agent/merchant`, data =
   amount single-value; pinned by new test). **12/12 tests pass**, no
   deprecation warnings. Redeployed (below); old vault drained back
   to owner first.
6. **README** upgraded: what/who/one-command demo, architecture
   diagram, contract ID + sample txs, judging mapping, honest limits.

## Redeployment

- Old vault `CCUGHK54…DC67WB` balance 19.95 USDC withdrawn to owner:
  `aaec4f76490805b1b9088e8b9f2e58fc2f4c6fd8fe9616eaa9ae3527589f4a68`
- New wasm 8,977 bytes, hash
  `e149964aac5f21a2b7268fb29c69febeee83fdc4e3b18b8707b32b906196e976`
- Upload tx `176ecc5c7d73e280809c8107652d35afb338a764ee9826d09e8fc83054be73cf`
- Create tx `d8620d141eedb890ec95863051694f3ef25d1d55831545b868b2ccc4d5dc4eb0`
- **Vault: `CA5O6GDSFCIKONKGXGFPH4TBR7HZRSYCTCR3IYXV2ZL73SEJYMWB7VMO`**
  (`deployment.json` updated)

## Demo evidence (run 1, all assertions ✓)

| Step | Result | Tx |
|---|---|---|
| Deposit 5 USDC | SUCCESS | `90f8fc683691bd6fc34253d7475c2ebad289fe113930a41709d7749a6795dade` |
| Set policy 0.10/5.00 | SUCCESS | `8ee8d286c21c33147d3387279f617f8c8eafa73c85aae718e62c09e0f15c9d18` |
| Agent buys API 0.05 | 200 paidVia=leash | `42471685277007b679196a9011b6754b146e7fb2e8dca981e2be2e1c0c1fa043` |
| Rogue overspend 0.50 | PerTxCapExceeded, tx FAILED on-chain | `5622acc771a5a53e2f23fc6bdbb8a034b2bb2c31ffd89b249b9ff325d24d970c` |
| Owner revoke | SUCCESS | `496f7700e4f80fd2b339719304cb84a610b99163051872a48d8315f9b2cffc6b` |
| Revoked buy attempt | rejected `Revoked` | (simulation; nothing submitted) |
| Re-enable policy | SUCCESS | `d7dbdc4b3789dd62ce87d3166e0c16a8aabc29f20faa5398a838b3985134c1e2` |
| Agent buys again | 200 | `9f688d3235857f3f6ff565427c94e1196e716126624eeccd7ca392ccab446c78` |
| Replay first hash | 402 already redeemed | — |

Run 2 (rerun/idempotence) also passed end to end: payment
`0ee6e6e4…`, overspend FAILED `faddb2ea…`, revoke `79adf6e7…`,
re-enable `39ccc8e2…`, payment `f8509649…`, final balance 4.8 USDC.

## Verification performed

- `cargo test`: **12/12** (11 phase-1 + pay event wire format).
- `node --test server/test/verify.test.mjs`: **6/6**.
- Demo run twice on testnet, exit 0 both, assertions in-script.
- Standalone server: unpaid GET → `402` with both `PAYMENT-REQUIRED`
  (stock x402) and `x-leash-terms` headers; `/leash/terms` and
  `/leash/policy?agent=` return live terms/policy.
- Dashboard: served locally, `/api/state` returns live vault state +
  both demo payments; headless Chromium screenshots at 1280px,
  390px, and full-page — hero tiles show real values ($0.10 / $5.00 /
  $0.05 / $4.90 at capture time), activity rows link to explorer,
  layout intact on mobile. Screenshots in `/tmp/leash-dash-*.png`
  (not committed).
- getEvents quirk found + handled: topic patterns need one segment
  per topic (`["pay","*","*"]`) and the RPC scans a bounded window
  per call, so the feed pages with cursor from ~9k ledgers back.

## Honest gaps / not verified

- **Freighter owner actions not exercised** (no wallet extension in
  headless VM): code path is standard (prepare → freighter
  signTransaction → send), buttons degrade with a clear message.
  Needs one manual test with Freighter on testnet.
- Stock x402 rail through facilitator still unproven for our server
  (phase-1 Coinbase `/verify` timeouts; challenge itself verified).
  Leash rail does not depend on it.
- Dashboard not deployed publicly yet (local only); no GitHub repo
  push yet (per instructions).
- Replay store is single-process JSON; proof expiry uses tx
  `createdAt` from RPC.
- Activity feed covers ~9k ledgers (~12h) due to RPC scan windows;
  older payments remain on the explorer.

## Next steps

1. Public GitHub repo + push (needs user go-ahead), deploy dashboard
   (Vercel) with `/api/state` as serverless or small Node host.
2. Manual Freighter test; demo video; DoraHacks submission fields.
3. Stretch: OZ facilitator API key retry for stock rail; smart-account
   rail (design B) only if time remains after submission is safe.
