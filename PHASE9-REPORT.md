# Leash phase 9 report (13 Dec 2026) — final feature phase

Vault **v5** `CAJCXQB7T7GEUB7FHG36JEVVQJAJJSVD3U7OMFL6QQJ4MTT2TA5WLGII`
(WASM `4e2d20ed…`, 77,537 bytes) on Stellar testnet, superseding v4.
Proof: `deployment-v5.json`, reproduce `node scripts/prove-phase9-contract.mjs`.
Dashboard: https://leash-xenon231techs-projects.vercel.app/

Tests: contract **68/68** (55 prior + 13 new), phase-9 dashboard/API
suite ALL PASS, SDK+CLI+templates+server 33/33, owner-console and
wallet-connect harnesses ALL PASS (390/1280), screenshots 390/1280
EN+ID zero horizontal overflow (`scripts/screenshot-phase9.mjs`).

## Plain-language simplification (user priority)

Hero is one simple idea — "pocket money for robots" /
"Anggap Leash seperti uang saku untuk robot" — with a 3-step
how-it-works (set the allowance → robot shops within the rules →
stop it anytime), everyday labels in EN and ID ("Max per purchase",
"Batas sekali belanja", "Cabut akses robot"), simple FAQ, demo box
vs your box unmistakable, plain errors first, and all jargon
(oracle/multisig/escrow/velocity) moved into collapsible advanced
details. No feature removed.

## Per item

1. **Agent-to-agent payments — done, proven.** `pay_agent` to a
   registered, non-revoked agent in the same vault under the payer's
   full policy; A→B and B→A real txs; self/unregistered/over-cap/
   over-threshold rejections proven.
2. **Scheduled auto top-up — done, proven.** Owner sets amount/
   interval/max-total; anyone executes when due, pulling via the
   owner's SAC allowance to the vault; missed intervals skipped,
   partial final pull to max-total then auto-disable, cancel.
   Depends on the owner keeping the allowance alive (documented).
3. **Blend yield — NOT integrated, blocked on testnet (honest).**
   Blend v2 testnet pool exists but its USDC reserve is BlendUSDC,
   not Circle testnet USDC (`get_reserve(CircleUSDC)` missing, pool
   Circle balance 0); no programmatic faucet; vault has no Blend
   accounting. Evidence + mainnet path in `docs/BLEND-YIELD.md`.
   No yield/APY number is claimed anywhere.
4. **Policy simulation — done.** Dashboard + SDK/CLI what-if replay
   of candidate caps/hours against real recent payments, labeled
   recent-window-only with non-checked rules listed.
5. **Policy history + rollback — done, proven.** Last 16 versions
   per agent snapshotted; rollback restores rules, preserves
   spent-today counters (proven on-chain).
6. **Team roles — done, proven.** Admin (policy/revoke/approve/
   unfreeze/rollback via `*_as`; NOT withdraw/multisig/deadman/
   roles/topup/reputation), Watcher/Viewer read-only registry.
   Admin-only withdraw failed on-chain. Honest limit: Admin is
   effectively fully trusted — policy power alone can drain via an
   Admin-controlled agent; documented in code + audit §8.
7. **Tax/bookkeeping reports — done.** Monthly CSV+JSON in
   dashboard/SDK/CLI, totals by agent/merchant/category, window
   incompleteness + "not tax advice" disclaimers.
8. **Merchant reputation — done, proven.** Owner score/flag +
   minimum; flagged always blocked, scored-below-min blocked,
   unscored allowed (documented); UI trust list + warnings.
9. **Refund requests — done, proven.** Agent/owner requests,
   merchant approves (funds merchant→vault) / rejects, requester
   cancels; double-approve rejected. Ref hash opaque; refund does
   not decrement spent-today.
10. **Public API — done.** Read-only `GET /api/state|policy|
    payments|reputation|docs` (+ bazaar), CORS, cache headers,
    honest window limits, `docs/API.md`.
11. **Human allowance mode — done.** Parents/kids + employers/
    employees framing, weekly presets + templates
    (`kids-weekly`, `employee-expenses`); weekly = daily cap × 7
    (no weekly counter, labeled); same vault engine.
12. **Voice alerts — done.** Opt-in only (persisted), mute + test,
    speechSynthesis EN/ID for approval-needed/frozen/low-budget;
    never speaks without enabling.

## Kept working / security

Own-vault creation deploys v5 WASM; multi-agent, approval, office
hours, categories, freeze, oracle USD caps, multisig, dead-man,
subscriptions, escrow, budget links, analytics, Bazaar discovery,
PWA, i18n/themes all retained; EURC vault still v2 and labeled.
Internal security re-review of v5 in `docs/SECURITY-AUDIT.md` §8
(not an independent audit; Admin-trust and mock_all_auths limits
stated). MPP remains cancelled and unclaimed.

## Honest gaps

- Blend yield blocked on testnet (item 3); mainnet path documented.
- Real Varial/Mises signing of new v5 actions untested (mock
  harness + identical owner-core paths; contract proof via demo keys).
- Demo Admin key is ephemeral/lost by design — nobody can act as
  that Admin; owner can assign a real one.
- CI workflow still unpushable (GitHub permission); Stellar
  Registry not published; passkey still unproven (phase 7).
- Video demo + DoraHacks submission still deferred per user.
