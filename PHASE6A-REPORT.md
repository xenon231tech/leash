# Leash — Phase 6A report: multi-agent vault contract v2

Date: 2026-12-13. Network: Stellar **testnet only**. No mainnet, no
user funds. No Vercel deploy, no GitHub push (parent handles final
publish). All hashes below are real testnet txs. Secrets stayed in
`~/.config/stellar-allowance/` (mode 600, incl. new `agent-b.secret`);
none printed or committed (diff secret-scanned).

## What shipped

1. **Contract v2** (`contracts/leash-vault/`, crate 0.2.0): one vault,
   many agents. Each agent address has its own policy (per-tx cap,
   daily cap, expiry, merchant allowlist, revoke) and own
   spent-today counter, now in **persistent storage** per agent
   (v1 used instance storage). New on-chain agent registry:
   `get_agents()` + `get_all_policies()` (registration order, max 64
   agents, `TooManyAgents` = error 12; replacing a policy never
   counts against the cap). Owner deposit/withdraw unchanged. Pay
   event wire format unchanged — topics `pay/agent/merchant`, data =
   amount — so the agent topic already identifies the payer; pinned
   by the existing test. Storage TTL bumps on state-changing calls.
   Wasm 10,383 bytes, 12 exported functions, built with
   `stellar contract build` (offline; network via Node SDK as before).
2. **Second agent identity**: agent B
   `GCLTJ6C67SGSCJGQZRTYL2MJG4Z7ZDG3JJZCA734QJVQAXPUWXTATG3L`,
   friendbot-funded (10,000 XLM) + USDC trustline
   `2c492b922a5a11dd0776caf217283a98b417e0c3c864c016269a7c870980447c`.
   `scripts/setup-accounts.mjs` now covers owner/agent/agent-b/merchant
   and friendbot-funds missing accounts. (Note: re-running setup also
   topped owner/agent testnet USDC up again — pre-existing target
   logic, play money.)
3. **Agent client / demo**: `LeashClient` is one-per-agent (address
   getter, multi-agent docs); `agent/vault.mjs` gained error 12 +
   `setPolicyArgs`. Rogue demo rewritten as a two-agent sequence
   (below), rerun-safe, assertions in-script. `scripts/leash-flow.mjs`
   updated to the multi-agent flow.
4. **Server verification**: strict checks + persistent replay guard
   preserved exactly; verifier now optionally takes an
   accepted-agents list (`LEASH_ALLOWED_AGENTS` env /
   `config.allowedAgents`, advertised as `acceptedAgents` in Leash
   terms; default null = any agent of the vault). Rejected-agent
   proofs are not burned. `/leash/policy?agent=` serves any agent via
   new `getAgentPolicy`. Standalone server verified live: 402 with
   `PAYMENT-REQUIRED` + `x-leash-terms`, `/leash/terms`,
   `/leash/policy?agent=<B>` returns B's live policy.
5. **Dashboard**: `/api/state` (local server + Vercel `api/state.js`,
   default vault = v2) returns `agents[]` with per-agent policy,
   caps/spent (effective spent-today, UTC-rollover aware), status.
   Hero card: vault tiles (agents, spent today combined, balance,
   active policies) + per-agent rows (Agent A/B, short address,
   per-tx/daily caps, spent today + meter, status pill). Activity
   rows label the paying agent. Owner console: per-agent policy
   copy + datalist of known agents. Design recipe kept; copy updated
   to multi-agent (hero, roles, FAQ, marquee).
6. **README** updated (multi-agent story, demo sequence, v2 contract
   + sample txs, 18+8 test counts, registry limit); package 0.2.0.

## Deployment (testnet)

- Wasm hash `6c972c9a983c7fac9b23c7ea1708215d60c89fd75d4184fa87424913bbea8128`
- Upload tx `4d9a2819bf758a91460d71d2ad6e75401edfd6b4a42cafd9539a936cb9f9247a`
- Create tx `56a9298803147e7570af41ffac99d65f052df407bd480826deba31267185eb07`
- **Vault v2: `CCS7PRHWIE3DZEV5YA352AUQITRUTF2DBDG776FJX7MOISPDOX7Q7Z7D`**
  (`deployment.json` updated, `version: 2`, agents/merchant recorded,
  `previousVault` = v1 `CA5O6GDSFCIKONKGXGFPH4TBR7HZRSYCTCR3IYXV2ZL73SEJYMWB7VMO`)
- Agent A `GDG74QDZXYPBAT67YBKK7VDHYGTEZBSIWDWKWZKTLFT4OZ6G76YBTU2M`
  (per-tx 0.10 / daily 5.00), agent B
  `GCLTJ6C67SGSCJGQZRTYL2MJG4Z7ZDG3JJZCA734QJVQAXPUWXTATG3L`
  (per-tx 0.25 / daily 1.00), merchant
  `GC5V3LZ2OM4SMLSOPTAQZEOELLB5R4KGR5PUEZ5UUHG43J6XGCE7TYWD`.
- **v1 vault deliberately NOT drained** (still holds 4.8 testnet
  USDC): the currently published dashboard still points at v1 until
  the parent publishes v2, so draining now would zero the live site.
  Withdraw v1 → owner after publish if desired.

## Demo evidence (run 1 on v2, all assertions ✓)

Price 0.05 USDC; A caps 0.10/5.00, B caps 0.25/1.00, expiry +7d.

| Step | Result | Tx |
|---|---|---|
| Owner deposit 5 USDC | SUCCESS | `146fd4c3dfd35df09b09f655f3ed18661b86870864857ec3244569cb74bcb501` |
| Set policy A 0.10/5.00 | SUCCESS | `51d9fa211ff5abbd505292a681e57e5acb70c844010d09d0ce108fd7e668e2bb` |
| Set policy B 0.25/1.00 | SUCCESS | `f59837442a2f154409b33628e12233af5af0cc5fdae1aa33136233ac4145034e` |
| A buys API 0.05 | 200, server names A | `b322799f80c068cec308e246544b1d64640d03e9a5049ea1e63e7a792b8259f5` |
| B buys API 0.05 | 200, server names B | `eeccad318cd48f35784bfaf26de64ce0dc7bcedfa2a00e6ca9c98f69a5b843d3` |
| B pays merchant 0.20 direct | SUCCESS (above A's cap) | `572958c8762e5f2f3b27b096e2e777084fc85e0cfba22913b5494f5521af042c` |
| A same 0.20 | PerTxCapExceeded (simulation) | — |
| Rogue A overspend 0.50 | PerTxCapExceeded, tx FAILED on-chain | `cf32fb90199461bb0ebcc2843a751e83e1678a2b280e3f1fe6f41d14f5fcdb89` |
| Owner revokes A only | SUCCESS | `fed4d283f630ca9977703077b436c382813c1fbc13690e597479364e078d5371` |
| A buy attempt | rejected `Revoked` | (simulation; nothing submitted) |
| B buys again | 200 — revoke isolation | `96f380cf440f0f7fe5c398d05d5ebe8d212601eb1ec410c5cebf47714d8cbe7e` |
| Re-enable A (set_policy) | SUCCESS | `a20e877955ff1d5cdca83194b86bdda53192b88e5fa50ebb052812385da87f38` |
| A buys again | 200 | `ddcb175f41cef4495808c87dce096fa9f0f4ea8e74b52a7e12c7a3b8c1a83a00` |
| Replay A's first hash | 402 already redeemed | — |

Final run-1 state: balance 4.6 USDC; A spent 0.05/5.00 active;
B spent 0.30/1.00 active.

Run 2 (rerun/idempotence) also passed end to end, exit 0: policies
`2e4acde5…`/`52a0e77d…`, payments `a4b42d4d…` (A), `c49b3779…` (B),
B direct `8db1fd97…`, overspend FAILED `6249f406…`, revoke A
`7e3410a5…`, B pays `26680a99…`, re-enable `5270cfc4…`, A pays
`91ea1ff2…`, replay rejected. Final: balance 4.2 USDC, A spent
0.05/5.00, B spent 0.30/1.00, both active.

## Tests

- `cargo test`: **18/18** (12 existing adapted + 6 multi-agent:
  independent caps, revoke isolation, unknown agent rejected
  (pay + revoke + registry), per-agent daily rollover, registry
  lists each agent once + `get_all_policies`, per-agent allowlist).
  No warnings.
- `npm run test:server`: **8/8** (6 existing + second-agent
  accepted/identified, allowedAgents reject-not-burned/accept/replay).
- Demo run twice on testnet, exit 0 both.
- Dashboard local (`npm run dashboard`): `/api/state` live v2 data
  (2 agents, A $0.10/$5.00 spent $0.05, B $0.25/$1.00 spent $0.30,
  balance $4.60 at capture, payments name agents). Headless
  Chromium: 390px agents card + rows render, no horizontal overflow;
  **390px menu regression check passed** — scrolled to #console,
  opened menu: overlay is BODY child (outside header),
  `position:fixed`, opaque `rgb(13,17,20)`, top 62px, full width,
  Close ✕, `aria-expanded=true`, body scroll locked; screenshot
  clean. 1280px hero + tiles verified. Screenshots in
  `/tmp/leash-390-agents.png`, `/tmp/leash-390-menu-open.png`,
  `/tmp/leash-1280-hero.png` (not committed).

## Files changed (local commits, not pushed)

- `a9fe8f0` contract v2 + tests + snapshots
  (`contracts/leash-vault/{Cargo.toml,Cargo.lock,src/lib.rs,src/test.rs,test_snapshots/}`)
- `78012c5` `scripts/setup-accounts.mjs`, `scripts/deploy-vault.mjs`,
  `deployment.json`
- `948a662` `shared/chain.mjs`, `server/{verify,app}.mjs`,
  `server/test/verify.test.mjs`
- `bdf0bc8` `agent/{vault,leash-client,rogue-demo}.mjs`
- `fdbc032` `scripts/leash-flow.mjs`
- `407b836` `dashboard/{index.html,server.mjs,api/state.js}`
- `41211f0` `server/index.mjs` (env doc)
- this commit: `README.md`, `package.json`, `PHASE6A-REPORT.md`

Untracked `BACKLOG.md` / `MPP-ASSET-RESEARCH.md` were already in the
tree (not from this phase) and were left untouched.

## Honest gaps / not verified

- **Not published**: production dashboard + GitHub still serve v1
  until parent deploys/pushes. `dashboard/api/state.js` default
  vault is already v2, so publish is a plain redeploy.
- v1 vault still funded (4.8 testnet USDC) by design until publish
  (see Deployment); owner can withdraw after.
- Freighter owner actions still not exercised (no wallet extension
  in headless VM; unchanged from phase 2). Console now targets any
  agent address via the same code path.
- Registry cap 64 agents/vault; `get_all_policies` returns all
  policies in one call (fine at demo scale, paginate/shard for a
  fleet). Revoked/expired agents stay in the registry by design.
- Effective spent-today in dashboard/API uses local UTC day vs the
  policy's `day_bucket` (contract resets on next payment); raw
  on-chain values are included alongside.
- Stock x402 facilitator rail unchanged/unproven (phase-1 limits
  stand); Leash rail does not depend on it.
- `cargo fmt` unavailable in this toolchain (rustfmt component not
  installed); code follows existing style manually. No compiler or
  test warnings.
