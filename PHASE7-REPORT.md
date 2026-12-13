# Leash Phase 7 Report (2026-12-13)

Testnet only. MPP cancelled by owner — not executed, not claimed.
Video demo + DoraHacks submission deferred by owner.

## Priority 0 — Create your own vault ✅
Connected Varial wallet deploys own v3 vault from uploaded WASM hash
`dc3dcbc6…f186` (createCustomContract, owner=connected, token=testnet
USDC), contract id parsed from tx, stored locally, Demo/My-vault
context switcher + banners, hero labeled "Demo vault · v3".
Non-owner demo deposit/policy/revoke/withdraw blocked pre-sign with
clear explanation. Proof via exact browser owner-core path with fresh
keypair (`deployment-own-vault-proof.json`): own vault
`CCB7AXRO…HPUPS`, create `ba1c2bcd…`, deposit `4c8aa260…`,
set_policy_v3 `d007c5e2…`, revoke `347b114e…`, withdraw `da3f100e…`.
User deposit on v2 demo vault confirmed in Mises (tx `1058c148…ef82e`);
UI polish shipped: short hash + clickable View on explorer, shortened
address chips + Copy with full value preserved.

## Contract v3 ✅ (items 1–3)
Vault `CAWJ66U4JJI3U4FB5O4RTOTUCA7NRAL74QZWU7Y7LMDACHUPYI5Y6WZR`,
48/48 contract tests. Approval threshold (request→approve/reject/
expire/cancel, re-checks all rules at execution, no budget
reservation), office-hours UTC windows (wrap midnight), category
budgets (vault-wide merchant mapping, per-agent caps/counters,
uncategorized rejected when caps configured). On-chain proof in
`deployment-v3.json` incl. failed txs for OutsideOfficeHours,
CategoryCapExceeded, PerTxCapExceeded, ApprovalRequired. EURC vault
remains v2 (token-generic; redeploy optional).

## Items 4–8 ✅
Notifications (`notify/`: HMAC webhooks, retry/backoff, Telegram-ready
with user env token, deduped poller; rejected/approval-needed only
from source data, honestly documented), policy templates
(research/trading-data/content), npm SDK `@leash/agent@0.1.0` local
publish-ready (not published; v2-compatible builders, config-driven
vault), read-only CLI verified live against testnet, CSV export
(SDK+CLI+dashboard button, ~12h RPC window limit stated).

## Items 9–11 ✅/documented
Security: internal review `docs/SECURITY-AUDIT.md` — no critical/high
in v2 under trust model; mediums incl. set_policy counter reset,
mock_all_auths assurance gap; property tests 200k ops held; v3
re-audit required; never claim unqualified "audited".
Passkey + sponsored fees: sponsored fees PROVEN testnet fee-bump tx
`bd01aa688424fed5c9fb71825b35841517f5dfe462575b0ec5a33b366123e47f`
(agent XLM unchanged); passkey buildable not proven (WebAuthn ceremony
+ relayer blockers documented).
Mainnet readiness: checklist/config/runbook in
`docs/MAINNET-READINESS.md`; verdict not mainnet-ready; no mainnet tx.

## Tests / QA
Contract 48/48 · server 8/8 · owner-console harness 62 PASS ·
wallet-connect 14 PASS · SDK/templates/notify/cli 24 PASS.
Screenshots 390/1280 hero/owner/menu/inbox inspected (inbox mock
pending state labeled; demo inbox empty on-chain).

## Honest gaps
Hero tiles show demo vault (labeled); my-vault state in owner console.
Agent payOrRequest fallback encoding checked, contract path proven,
client live fallback not separately proven. Real Varial/Mises signing
of new actions untested (mock + identical-core Node proof). SDK
builders target v2-compatible subset; v3-specific builders follow-up.
CI workflow still blocked by GitHub permission (phase 6). Stellar
Registry not published.
