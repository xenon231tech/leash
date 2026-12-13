# Leash — Phase 6 report: multi-agent, EURC, CI, publish (+ MPP/registry status)

Date: 2026-12-13. Network: Stellar **testnet only**. No mainnet, no
user funds. All hashes are real testnet txs. Secrets stayed in
`~/.config/stellar-allowance/` (mode 600); none printed or committed
(diff secret-scanned before push). Video demo + DoraHacks submission
deferred by the user until development is done. Backlog phases 7/8/9
are owner-approved and **queued, not started** (see `BACKLOG.md`).

## 1. Multi-agent vault v2 (phase 6A, summarized)

Full evidence in [PHASE6A-REPORT.md](./PHASE6A-REPORT.md).

- Vault v2 `CCS7PRHWIE3DZEV5YA352AUQITRUTF2DBDG776FJX7MOISPDOX7Q7Z7D`
  (wasm `6c972c9a…`, upload `4d9a2819…`, create `56a92988…`): one
  vault, per-agent policy/caps/daily counter/allowlist/revoke,
  on-chain agent registry (`get_agents`/`get_all_policies`, max 64).
- Agent A `GDG74QDZ…TU2M` (0.10/5.00 USDC), agent B
  `GCLTJ6C6…TG3L` (0.25/1.00), merchant `GC5V3LZ2…TYWD`.
- Demo evidence (run 1, rerun also passed): A buys
  `b322799f…`, B buys `eeccad31…`, B pays 0.20 above A's cap
  `572958c8…`, rogue A overspend failed on-chain `cf32fb90…`,
  revoke A only `fed4d283…`, B still pays `96f380cf…`, re-enable A
  `a20e8779…`, replay rejected.
- Tests: contract **18/18** (`cargo test`), server **8/8**
  (`npm run test:server`) — re-verified in phase 6C.
- Dashboard multi-agent (agents card, per-agent rows, activity agent
  labels); 390px menu regression verified in 6A and layout re-checked
  in 6C (below).

## 2. MPP dual-rail merchant — pinned, proof BLOCKED (honest)

Research verdict ([MPP-ASSET-RESEARCH.md](./MPP-ASSET-RESEARCH.md)):
stock `@stellar/mpp` charge **acceptance** is feasible; vault-enforced
payment to an external MPP endpoint is **not** stock-feasible and is
not claimed.

- Isolated package `mpp/` created (not an npm workspace, so the SDK 15
  tree cannot hoist into Leash core on SDK 17), pinned exactly:
  `@stellar/mpp@0.7.1`, `mppx@0.6.31`, `@stellar/stellar-sdk@15.1.0`,
  plus `viem@2.51.0` (newer viem peer-requires `mppx>=0.17.0` and
  breaks resolution — found during install). Install succeeded:
  133 packages, lockfile committed.
- **Blocker:** running/importing the newly installed third-party MPP
  code was paused by an execution-risk security check in the build
  environment, which requires explicit owner approval to execute the
  new packages. No MPP settlement tx exists yet, so the merchant's
  live rails remain **x402 exact + Leash vault**; MPP is not claimed
  as live in README, dashboard FAQ, or server terms (all say proof
  pending). Planned proof + scoped claim are documented in
  `mpp/README.md`: merchant accepts x402 + Leash vault + MPP rails;
  Leash policy enforcement applies to the vault rail.
- Next step: owner approves executing `@stellar/mpp@0.7.1`/`mppx@0.6.31`
  in the isolated package; then implement charge route + client,
  capture 402→200 + settlement hash, update claims.

## 3. EURC second asset — DONE, real payment

Vault contract is token-generic; second instance deployed for EURC.
Script: `scripts/eurc-vault.mjs`; record: `deployment-eurc.json`.

- Asset `EURC:GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO`,
  SAC `CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ`.
- Trustlines: owner `4ffd07a02448901f3100881bf18e82a5438eb1e0aca5646d38cb930148c8e482`,
  merchant `214447bcbfd5dd3566bc00a3247ca64e71c0bc62a735f75f2fd5ded5ea1a95c0`.
- Funds obtained **without captcha**: XLM→USDC→EURC path payment
  `b1304c6e6bb5b03062af2db4fa13a1983b288e28f883d6f552f9a59ae8caca5d`
  (8,000 free testnet XLM → 0.0018974 EURC). Testnet EURC liquidity
  is nearly empty (USDC/EURC pool held 0.0044109 EURC total), so
  amounts are micro and disclosed as such. Normal amounts need the
  Circle faucet (captcha, manual): https://faucet.circle.com/ →
  Stellar Testnet → EURC → owner address.
- EURC vault `CCAABMKS2JNKRESVGUGJC4FKQVZ3Q45MUHYVMCF33QMUHR2ZE74AF6FD`
  (create `17784f97f968dd7329d231cf825b69867be49e6952aafa85bcb2660d6e92dfda`,
  same wasm hash as USDC vault).
- Deposit 0.0012 EURC
  `7ec581e6782b7507997c9705ac27b8eba43fe3c9a68bc4b66b9333757e0a209b`;
  policy agent A per-tx 0.0005 / daily 0.001 EURC
  `58bc775dafb8737da9614af85ef2b5f17df3b1d16bea9ef9c99ebea841862b40`;
  over-cap 0.0006 rejected `PerTxCapExceeded` (simulation);
  **real EURC pay 0.0005 EURC**
  `8b0954a2677256feba4df3d24504d7171d10bb9709e179053a7b59fc22dd8a07`
  (merchant EURC 0 → 5000 stroops, vault left 0.0007 EURC).
- Server terms (`/leash/terms`) list USDC + EURC assets; dashboard
  `/api/state` (local + Vercel) reports `eurcVault` live from chain;
  dashboard FAQ explains EURC + USDT0.
- **USDT0:** mainnet-only on Stellar, no real testnet USDT0 —
  README roadmap wording only.

## 4. Varial rename + wallet connect bug fix (user-reported, Mises)

- Freighter was renamed **Varial** (Oct 2026; same wallet, SDF,
  `@stellar/freighter-api` package unchanged). All user-facing
  dashboard + README references renamed: "Varial (formerly
  Freighter)" on first mention, then Varial; Chrome Web Store link
  https://chromewebstore.google.com/detail/bcacfldlkkdogcmkkibnjlakofdplcbk
  added where install is mentioned. Code/package names unchanged.
  Historical phase reports keep the old name.
- **Bug root cause:** user on Mises mobile got
  "requestAccess is not a function". The esm.sh bundle of
  `@stellar/freighter-api@6.0.1` exports **only a default export**
  (verified by fetching the bundle: `export { z as default }`), so
  the `import()` namespace has no named `requestAccess`. The old
  code called `namespace.requestAccess()` and always threw — this
  was never a missing-extension problem.
- **Fix:** robust wallet adapter in `dashboard/index.html`
  feature-detecting: test hook, injected providers
  (`window.freighterApi`/`varialApi`/`freighter`), module default /
  nested default / named exports; connect via `requestAccess`, else
  `setAllowed`+`getAddress`, else `getAddress`/`getPublicKey`;
  network via `getNetworkDetails` or `getNetwork`;
  `signTransaction` returning `{signedTxXdr}` or bare string.
  Distinct errors: extension not detected / API mismatch / wrong
  network (prompt Testnet) / user rejected. Status lines given
  reserved block layout (`min-height`, `clear:both`, aria-live) so
  wallet/status text can never overlap.
- **Evidence:** mocked-provider harness
  `scripts/test-wallet-connect.mjs` (headless Chromium, CDP):
  **14/14 PASS** — 7 scenarios × 390px + 1280px (no extension, old
  API, new Varial API, default-export shape, wrong network,
  rejected, API mismatch; success shows address), asserting no
  status overlap and no horizontal overflow. Real Varial extension
  in Mises still needs the user's own retry (no extension in VM).

## 5. Repo quality

- GitHub Actions CI `.github/workflows/ci.yml` written: contract
  `cargo test` + server `npm ci && npm run test:server` on push/PR.
  Note in file: `mpp/` intentionally not a workspace / not installed
  in CI (SDK 15 pin isolation; proof pending). **Push blocker:** the
  GitHub integration returned `403 Resource not accessible by
  integration` for the workflow file (GitHub App lacks workflows
  permission), so the phase-6 push went without it; the file is in
  the local commit and must be added via GitHub web UI or after
  granting the app workflows permission. CI badge will not resolve
  until then.
- `LICENSE` MIT (Mohamad Ikhsan); README links it, adds CI badge,
  multi-agent/EURC/MPP status, honest limits, queued phase 7/8 note.
- Dashboard QA 390px + 1280px screenshots (console/Varial, hero,
  agents): clean, no overflow (comparison table scrolls by design).

## 6. Stellar Registry — not published (blocker documented)

`stellar registry` plugin is not installed in the build environment
(`stellar 30.0.1` present, `registry` subcommand unrecognized). A
`cargo install stellar-registry-cli --locked` attempt did not
complete (service restart during the long compile; no binary
produced). No `publish-hash`/`register-contract` was run, nothing is
listed under `unverified/`, and **no verified badge is claimed**.
Retry when the CLI can be installed (e.g. `cargo binstall
stellar-registry-cli`), then publish wasm hash `6c972c9a…` as
`unverified/leash-vault` v0.2.0 + register vault v2.

## 7. Publish

- Vercel production redeployed (SSO off):
  https://leash-xenon231techs-projects.vercel.app/ — deployment
  `dpl_dQVzHoTENdeGhy6Qvq9ee9QkZpjy` (first 6C deploy
  `dpl_5GAH1cwdrr9Tbd9pSiHdpvXkbR23`, redeployed again with the
  wallet fix). Verified: HTTP 200, Varial copy present, no
  "Connect Freighter" text, `/api/state` serves vault v2
  multi-agent real data (balance 4.2 USDC, agents A 0.10/5.00 spent
  0.05, B 0.25/1.00 spent 0.30, 10 payments) + `eurcVault`
  0.0007 EURC.
- v1 vault drained to owner after production served v2: withdraw
  4.8 USDC `6848689fcfd7a6727d10594579f1968ca76eda7bd900c3f38838b472bcec9957`,
  v1 balance now 0.
- GitHub: one snapshot push to `xenon231tech/leash` including
  `BACKLOG.md` + `MPP-ASSET-RESEARCH.md` (secrets scanned, text
  files only); sync record updated adjacent to the workspace.

## Queued (approved, NOT started)

Phase 7: owner co-sign, time windows, category budgets,
notifications, policy templates, npm SDK, CLI plugin, CSV export,
contract audit/fuzz, passkey + sponsored fees, mainnet readiness.
Phase 8: auto-freeze, oracle USD caps, multi-sig, dead-man switch,
subscriptions, escrow, Bazaar discovery, payment links, analytics,
PWA, i18n/theme, status page/docs. Phase 9 also queued in
`BACKLOG.md`. Video + submission remain deferred by the user.

## Honest gaps

- MPP settlement proof pending owner approval to execute new packages
  (section 2) — biggest open item.
- Registry publish pending CLI install (section 6).
- EURC amounts micro (liquidity); faucet needed for normal amounts.
- Real Varial/Mises connect needs user retry; Freighter/Varial owner
  actions still not exercised with a real extension in the VM.
- CI workflow written but not yet on GitHub (workflows-permission 403, section 5);
  local equivalents pass (18/18 + 8/8 + wallet harness 14/14).

## 8. Owner-action deposit bug fix (user-reported, Mises, 2026-12-13)

User connected Varial successfully, then Deposit 5 failed with
"r.clone is not a function". Root cause: the page loaded
`@stellar/stellar-sdk@17` from esm.sh, which splits the SDK into
dozens of separately-bundled modules; class identity breaks across
those copies and `prepareTransaction` dies in Mises. Same CDN-fragility
class as the freighter-api default-export bug (section 4).

Fix:
- Official single-file browser bundle vendored same-origin, pinned
  17.5.0: `dashboard/vendor/stellar-sdk.min.js`
  (sha256 `22e181ee26d454b446b6ce1906842d007d59a3747d9e6a87109c45749eb367d7`,
  refresh via `scripts/vendor-sdk.mjs`). Pinned esm.sh with
  default-unwrap remains only as a fallback; SDK shape is
  feature-detected before use.
- Shared logic extracted to `dashboard/owner-core.js` (browser +
  Node proof use the exact same code path): validate -> build ->
  simulate/prepare -> sign callback -> submit -> poll to
  SUCCESS/FAILED, hash + explorer link shown, buttons disabled
  while busy.
- Amount inputs are text + `inputmode=decimal`; Indonesian decimal
  comma parses ("0,10" = 0.10, also "1.000,50"), invalid/zero/
  over-limit amounts and per-tx > daily are rejected with clear
  messages before any signing prompt.
- Demo-vault ownership is explicit in UI and enforced pre-sign:
  anyone can Deposit their own testnet USDC; Set policy / Revoke /
  Withdraw are owner-only and non-owners get a clear explanation
  instead of an on-chain auth failure.
- Friendly error messages first, technical detail secondary.

Evidence:
- `scripts/test-owner-actions.mjs`: unit parse/validate 20/20 +
  headless harness (mock Varial sign + mock RPC, real vendored SDK
  builds txs) deposit/set_policy/revoke/withdraw confirmed at
  390px and 1280px, invalid amount blocked pre-sign, no overflow;
  screenshots inspected. Wallet-connect harness still 14/14,
  server tests 8/8.
- Real testnet proof via `scripts/prove-owner-actions.mjs` (demo
  owner key through owner-core): deposit 1 USDC
  `ee008aed3448628e3d8e0a6b9d8207eb3df83a2c2d908f4967fce8d5d0a4f100`,
  set_policy (0,10/5) `c3f3c8516bf9e58f6aec8f92e8e6b243ec8b6df1142290efe2a0864cd6a6da47`,
  revoke agent A `5154f18115acbf3d13834e9d800140db7c59ee141318b4cf152f7a2230eff1fb`,
  set_policy re-enable `7b029144e8c51405b5b0c40b5edc3dce40c8d315c2a277b0f7ae03e227584e11`,
  withdraw 1 USDC `a48b2d91d29b4663d44bbbb414d6fd880c7321b1d3bf7e7ee7bbb664cc796036`.
  Vault left as found (agent A active, 0.10/5.00).
- Still needs the user's own Mises/Varial retry for the real
  extension path (no extension in VM).
