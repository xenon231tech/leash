
# Leash development backlog (user approved ALL, 13 Dec 2026 ~10:16 WIB)
Video demo + DoraHacks submission deferred by user until development done.

## Phase 6 — DONE, see PHASE6-REPORT.md
- Multi-agent vault (per-agent policy/caps/revoke isolation)
- MPP rail spike/build if provable
- Second asset (EURC/USDT0) real payment if liquidity exists
- CI GitHub Actions, LICENSE MIT, Stellar Registry check
- Dashboard multi-agent update, menu regression check

## Phase 7 queue (round 2) — DONE, see PHASE7-REPORT.md
1. Owner approval/co-sign for large payments above threshold
2. Office-hours time-window rules
3. Per-category budgets
4. Real-time notifications (Telegram/webhook) on spend/reject/near-cap
5. Policy templates (research/trading/content agent presets)
6. npm SDK for developers
7. CLI plugin (policy + spend from terminal)
8. CSV history export
9. Contract security audit: fuzz tests + review, honest README results
10. Passkey owner signup + sponsored fees (if feasible)
11. Mainnet readiness checklist/config (no mainnet deploy without user)

## Phase 8 queue (round 3) — DONE 13 Dec 2026, see PHASE8-REPORT.md
1. Auto-freeze on spend anomaly
2. USD-denominated caps via price oracle
3. Multi-sig owner
4. Dead-man switch (funds return to backup address)
5. Recurring subscriptions under policy
6. Escrow hold/release
7. x402 Bazaar merchant discovery filtered by allowlist
8. One-time payment/budget links
9. Spend analytics charts + budget forecast alerts
10. PWA installable dashboard + push
11. Indonesian i18n + light/dark toggle
12. Status page + integration guides/docs

Rules: testnet only, prove with tx hashes/tests, honest limits, one GitHub push per phase, quality over quantity, menu mobile regression check each dashboard change.

## Phase 9 queue (round 4) — DONE 13 Dec 2026, see PHASE9-REPORT.md (item 3 Blend yield blocked on testnet, documented; plain-language website simplification done)
1. Agent-to-agent payments under policy
2. Scheduled auto top-up from owner wallet
3. Yield on idle vault funds via Blend
4. Policy simulation/what-if before applying
5. Policy version history + rollback
6. Team workspaces with roles (admin/watcher/viewer)
7. Tax/bookkeeping reports
8. Merchant reputation scores + warnings
9. Refund requests via contract
10. Public Leash API
11. Human allowance mode (kids/employees)
12. Voice alerts

## Cancelled by user 13 Dec ~10:43 WIB
- MPP rail: user said "REL MPP gausah" — do not execute MPP packages, do not claim MPP. Remove/keep isolated research only, README must not promise MPP.

## Priority clarity fix (13 Dec ~10:44 WIB)
- Live dashboard vault is a DEMO vault owned by assistant-generated testnet owner keypair, not the visitor's wallet. Website must label this clearly and warn visitors not to deposit into demo vault. Add "Create your own vault" flow so connected Varial user becomes owner of own vault (deploy/init) before deposit/policy actions. Until then owner actions must check connected address == vault owner and block with clear message otherwise.

## UI polish (user screenshot 13 Dec ~10:51 WIB, deposit confirmed Mises tx 1058c148...ef82e)
- Success message: short hash + clickable "View on explorer" link, not full hash/URL wrapped text.
- Agent/merchant address inputs: shortened display, copy button, full value preserved.
