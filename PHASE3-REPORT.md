# Leash — Phase 3 report (publish)

Date: 2026-12-13. User approved GitHub publish + website deploy.
Testnet only; no secrets in repo or deployment (scan below).

## Website (Vercel)

- **Live: https://leash-xenon231techs-projects.vercel.app/**
- Project `leash` (`prj_eakgWyEM92iljl0j9Z2o4ea0K57Z`), production
  deployment `dpl_DHzohXKMR8nMhqsbAmsYzkBjUEk3`, state READY.
- Direct file-upload deploy (`scripts/deploy-vercel.py`): static
  `dashboard/index.html` + serverless `dashboard/api/state.js`
  (read-only Soroban RPC simulate + getEvents, no secrets) +
  `dashboard/package.json` (`@stellar/stellar-sdk`). SSO protection
  turned off so the site is public.
- Design recipe intact (black/off-white bands, `#F2D24B` pills,
  pastel tiles, mono labels, safeguards marquee, giant "leash"
  wordmark); testnet labels clear; owner console signs via Freighter
  client-side.
- Verified live after deploy:
  - `GET /` → HTTP 200, hero "Put your AI agent on a leash" present.
  - `GET /api/state` → real chain data matching testnet: vault
    `CA5O6GDSFCIKONKGXGFPH4TBR7HZRSYCTCR3IYXV2ZL73SEJYMWB7VMO`,
    balance 4.8 USDC, per-tx cap 0.10, daily cap 5.00, spent today
    0.05, latest ledger advancing, recent `pay` events with explorer
    links (newest `f8509649…`).
  - Mobile layout was verified headless at 390px in phase 2 (same
    HTML); not re-screenshotted against production in phase 3.

## GitHub

- **Repo: https://github.com/xenon231tech/leash** (public, created by
  user with description set).
- Secrets scan before push: no Stellar secret-key pattern
  (`S` + 55 base32 chars) in any tracked file; no `.env`/key files
  tracked; the only `secret =` matches read keys from
  `~/.config/stellar-allowance/` at runtime. `.gitignore` covers
  `node_modules/`, `target/`, `.env*`, `*.secret`, `server/data/`.
- One snapshot push, text files only (no `node_modules`, no
  `target/`, no binaries). Commit SHA is recorded in the adjacent
  sync record `stellar-allowance.muse-github-snapshot-sync.json`
  (kept outside the repo by design) and in the phase-3 handoff.
- README updated with live website + repo URLs before the push.

## Remaining / next

- Manual Freighter owner-action test (needs a browser wallet).
- Demo video + DoraHacks submission fields (deadline
  30 Dec 2026 03:00 WIB).
- Stock x402 facilitator rail still unproven for our server
  (phase-1 timeouts); Leash rail does not depend on it.

- Push commit: `5be4d40847b7ed5fec5a495bed2d7d4947b9f838` (verified via list_commits + README read-back; this line added locally after push, remote report differs only by it).
