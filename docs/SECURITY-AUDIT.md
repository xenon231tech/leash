# Leash vault — security audit (phase 7, trust workstream)

**Date:** 13 December 2026 · **Network:** Stellar testnet only ·
**Auditor:** internal review (same team that built it — **not** an
independent audit, and not a substitute for one before mainnet funds)

## 0. Scope and snapshot

| Item | Value |
|---|---|
| Code reviewed | `contracts/leash-vault/src/lib.rs` (387 lines) + `src/test.rs` (18 tests) + `Cargo.toml`/`Cargo.lock` |
| Snapshot | vault **v2** (multi-agent), `lib.rs` sha256 `d94801861eda6aa739c52c65feafdd46c357068543ae34c980cb1540215d47b8` |
| Deployed instance | `CCS7PRHWIE3DZEV5YA352AUQITRUTF2DBDG776FJX7MOISPDOX7Q7Z7D`, wasm hash `6c972c9a…a8128` (per `deployment.json`) |
| Token assumption | SEP-41 Stellar Asset Contract (testnet USDC / EURC SAC) chosen by the deployer |
| SDK | `soroban-sdk 30.0.0` (locked), `overflow-checks = true`, `panic = "abort"`, no `unsafe`, no other dependencies |

> **v3 is landing in parallel.** The working tree's `lib.rs` changed
> during this review. Everything below is about the **v2 snapshot
> above**. Any v3 change — however small — needs a re-audit of the
> diff before its deployment is trusted, and the static checker
> (`scripts/audit-static.mjs`) must be re-run against it.

**Method:** line-by-line manual review of every entry point
(auth, caps accounting, day bucket, allowlist, expiry, revoke,
deposit/withdraw, overflow, reentrancy/CEI, storage TTL, events,
admin powers), a static tripwire script
([`scripts/audit-static.mjs`](../scripts/audit-static.mjs), 34 checks:
25 pass / 8 warn / 0 fail / 1 info on the v2 snapshot), model-based
property tests ([`docs/fuzz/`](fuzz/README.md), 200,000 seeded
operations), and a read-only invariant check against the live testnet
vault (all invariants held, 13 Dec 2026).

**Not done, honestly:** the Rust test suite was not re-run by the
auditor (building would write into `contracts/`, out of scope for this
workstream); the deployed wasm was not rebuilt to verify it matches
this source (reproducibility check is a mainnet gate, §7); no formal
verification; the merchant server, dashboard, and agent client were
out of scope except where they touch contract trust assumptions.

## 1. Verdict in one paragraph

No critical or high-severity flaw was found in the v2 vault **under
its stated trust model**: an honest owner key, a genuine SAC token,
and allowlisted merchants the owner actually trusts. A compromised
agent key is bounded by its per-transaction cap, daily cap, allowlist,
and expiry, and revoke takes effect at execution time (pre-signed
payments submitted after a revoke fail). The real risks are
concentrated where the design says they are: **the single owner key
can do everything, forever, with no rotation or pause**; **replacing
a policy silently resets that agent's daily counter**; and the
**test suite mocks all authorization**, so the most security-critical
behavior has no negative tests. Those three items, plus an external
audit, are the gates between this testnet vault and real money.

## 2. Findings, severity-ranked

### High — none found in v2 under the trust model above

This is a statement about one 387-line contract reviewed by its own
team, not assurance. §7 lists what would change it.

### Medium

**M1. `set_policy` resets the daily counter on every replacement.**
Replacing a policy — even with identical caps, e.g. to edit the
allowlist or extend expiry — sets `spent_today = 0` and
`revoked = false`. An agent that already spent its full daily cap can
spend it again the same UTC day after any policy edit. This is
documented behavior (and how revoke is undone), and only the owner
can trigger it, but it makes "daily cap" mean "cap since last policy
edit," which will surprise operators and auditors. The model property
tests pin this behavior explicitly so it cannot change silently.
*Fix (v3): preserve `spent_today`/`day_bucket` when the day bucket is
unchanged; add a separate explicit `reinstate`/`reset_counter` if the
reset is wanted, and emit it in the event.*

**M2. Authorization is never negatively tested.**
All 18 Rust tests run under `env.mock_all_auths()`. There is no test
that a non-owner cannot `set_policy`/`revoke`/`withdraw`, that a
stranger cannot `pay` as an agent, or that `deposit` pulls only from
an authorizing `from`. The code reads correctly (every state-changing
entry point calls `require_auth` on the right address — verified by
`scripts/audit-static.mjs`), but a future refactor could drop an auth
check and the whole suite would stay green. For a contract whose
entire value is authorization, this is the biggest assurance gap.
*Fix: exact test list in §6.2; treat as a mainnet gate.*

**M3. Single owner key = total, permanent control; no rotation,
pause, or recovery.** The owner can withdraw the entire balance and
rewrite any policy at any time. Owner and token are immutable: no
`set_owner`, no upgrade function, no pause/freeze, no sweep. That
immutability is also a feature (no admin rug via upgrade), but it
means a lost owner key locks the funds forever (agents can only spend
to allowlisted merchants until expiry), and a compromised owner key
is unrecoverable — the only incident response is racing the attacker
to `withdraw` first. *Mitigations before mainnet: owner = multisig or
passkey smart account with multiple signers (see
[PASSKEY-SPONSORED-FEES.md](PASSKEY-SPONSORED-FEES.md) — the vault's
`owner: Address` already accepts a contract account), and/or a v3
two-step owner rotation. See the incident runbook in
[MAINNET-READINESS.md](MAINNET-READINESS.md).*

**M4. Shared pool, no global cap, no per-agent segregation.** Caps
are per-agent, funds are not. The sum of daily caps can exceed the
balance; agents race first-come-first-served and one agent can starve
the others by spending early in the day. A compromised agent also
drains at its full daily rate to any allowlisted merchant — if a
merchant colludes (or is the attacker), the allowlist is the only
barrier and it has already been passed. *This is inherent to the
one-vault design; document it, size daily caps against the funded
balance, and consider a vault-wide daily cap in v3.*

**M5. Storage archival after ~29 idle days; constructor doesn't bump
TTL.** Instance storage and each policy entry are bumped to 500,000
ledgers (~29 days at 5 s/ledger) on state-changing calls, only when
below the 100,000-ledger (~5.8 day) threshold. Reads
(`get_policy`/`get_agents`/`balance`) never bump. A vault left idle
longer than that archives: entries become inaccessible until restored
(auto-restore on invocation since Protocol 23, rent charged to the
transaction submitter). Funds are **not** lost, but the first
transaction back must carry the restore footprint and pay rent — the
current agent client path for that is untested. The constructor also
doesn't bump TTL, so a deploy-then-idle vault archives sooner than
29 days. Separately, `get_all_policies` silently **skips** an agent
whose policy entry is missing/archived, so a dashboard can under-report
agents instead of erroring. *Fix (v3): bump in the constructor;
consider a longer extend-to; make `get_all_policies` surface missing
entries; test the restore path end-to-end on testnet.*

### Low

- **L1. Overflow panic at extreme caps.** `spent_today + amount` is
  unchecked arithmetic. With `overflow-checks = true` it panics
  (transaction fails, no wrap, funds safe) rather than exceeding the
  cap — but only reachable when `daily_cap > i128::MAX / 2`, i.e. a
  nonsense policy the owner set. `set_policy` places no upper bound
  on caps. *Fix: `checked_add` → `DailyCapExceeded`, and/or bound caps
  to a sane maximum.*
- **L2. Unbounded allowlist.** No length limit, duplicates allowed.
  Rent grows with the list and `pay` does a linear `contains()` scan,
  so a huge allowlist makes every payment more expensive for the
  agent (fee griefing by owner misconfiguration) and can make
  `set_policy` itself exceed resource limits. *Fix: cap at e.g. 32–64,
  reject duplicates.*
- **L3. Registry slots are never freed.** Max 64 agents, ever;
  revoked/expired agents keep their slot. Filling the registry (only
  the owner can) permanently blocks new agents on that vault.
  *Fix: removal function, or document "redeploy to reset."*
- **L4. Anyone can deposit.** `deposit(from, amount)` requires
  `from`'s auth but not that `from` is the owner, despite the doc
  comment. Donated funds immediately become spendable under existing
  agent policies. Benign for the owner, dangerous for a donor who
  fat-fingers the demo vault address — the dashboard must warn
  visitors never to deposit into the demo vault. *Fix: require
  `from == owner`, or document third-party deposits as a feature.*
- **L5. No guard against allowlisting the agent/owner/vault itself.**
  If the owner allowlists an agent's own address, that agent can pay
  itself up to its daily cap — allowance becomes cash. Contract
  can't know intent; *dashboard/CLI should warn, v3 could reject
  `merchant == agent`.*
- **L6. Midnight double-spend window.** UTC day buckets mean an agent
  can spend a full daily cap at 23:59 and another at 00:01 — 2× the
  "daily" cap within minutes. Inherent to bucket designs; document
  wherever the daily cap is marketed. A rolling-window cap is the
  alternative (the OpenZeppelin spending-limit policy uses one).
- **L7. `PolicySet` event omits the allowlist.** Indexers and
  notification services cannot reconstruct policy state from events
  alone; they must also read contract state. The `pay` event
  (topics `pay, agent, merchant`, data `amount`) is sufficient for
  merchant verification and is pinned by a wire-format test.
- **L8. Dead error variants; panics instead of typed errors.**
  `AlreadyInitialized`/`NotInitialized` are defined but unused; the
  constructor and `owner()`/`token()` panic with strings. The
  constructor's "already initialized" check is unreachable in normal
  deployment (constructor runs once, atomically with creation).
  Cosmetic, but typed errors are cheaper to handle in clients.
- **L9. Wrong-token funds are stuck.** Any SEP-41 token other than
  the vault's configured token sent to the vault address can never be
  recovered (no sweep). USDC sent by plain transfer (not `deposit`)
  is fine — it's just balance, owner-withdrawable.
- **L10. Policy privacy is zero.** Policies, allowlists, counters,
  and every payment are public on-chain, and error codes
  (`Revoked` vs `Expired` vs `DailyCapExceeded`) let anyone probe an
  agent's state via simulation. Expected on a public ledger; say so
  in user docs.

### Informational / by design

- **Revoke vs in-flight payments:** ordering is by ledger inclusion.
  A pay transaction included before the revoke succeeds; one included
  after fails, including pre-signed ones. Emergency stop for the
  whole vault is one `withdraw` of the full balance (faster than up
  to 64 revokes) — see runbook.
- **Pre-signed payment timing:** an agent's signed `pay` authorization
  is bound to the exact merchant/amount by the Soroban auth tree, but
  whoever holds it can choose when to submit within its expiry
  ledger — including across a midnight boundary. Short auth expiries
  in clients mitigate.
- **Ledger timestamp trust:** expiry and day bucket use ledger close
  time; validator drift is seconds. Don't set expiries that need
  second precision.
- **`spent_today` reads stale after midnight** until the agent's next
  payment rolls the bucket. The dashboard already compensates;
  other integrators must too.
- **Phishing vaults:** anyone can deploy a look-alike vault naming
  any owner/token. Clients must pin the contract ID, never trust a
  vault address supplied by a counterparty. (The merchant-terms flow
  does the reverse: the agent must pin which vaults/merchants it
  trusts.)
- **Token trust assumption:** the contract assumes `transfer` moves
  exactly `amount` (true for SAC USDC/EURC). A fee-on-transfer or
  malicious token chosen at deploy time would break merchant
  verification, which trusts the `pay` event amount. The token is
  immutable, so this is a deploy-time decision — verify the SAC
  contract ID character-for-character (see MAINNET-READINESS.md).

## 3. What was verified good

- **Auth placement:** `set_policy`/`revoke`/`withdraw` require owner
  auth; `pay` requires the agent's auth; `deposit` requires the
  funder's auth. No other state-changing surface exists. No upgrade,
  admin, pause, or sweep backdoor.
- **Check order in `pay`:** amount > 0 → policy exists → not revoked →
  not expired (`now >= expiry` is expired) → per-tx cap → allowlist →
  day rollover → daily cap → balance → **counter updated and stored
  before the token transfer** (checks-effects-interactions). A failed
  transfer rolls back the whole transaction including the counter.
- **Reentrancy:** the only cross-contract call is to the configured
  token; Soroban's host forbids re-entering a contract already on the
  call stack, and state is written before the call regardless.
- **Isolation:** policies/counters/revocation are per-agent persistent
  entries; the registry is instance storage capped at 64. Model
  property I6 asserts no cross-agent mutation over 200k random ops.
- **Events:** emitted only on success (atomic), `pay` wire format
  pinned by test.
- **Build profile:** overflow checks on, LTO, stripped, single
  pinned dependency, no `unsafe`.

## 4. Threat-model summary

| Attacker | Worst case | Bounded by |
|---|---|---|
| Compromised / prompt-injected agent key | Spends to allowlisted merchants at daily-cap rate until expiry or revoke; burns its own (or sponsor's) fees | per-tx + daily caps, allowlist, expiry, revoke |
| Rogue merchant (allowlisted) | Collects up to daily cap per agent that allowlists it, incl. for junk/no service | caps; merchant verification is the merchant's own problem |
| Stranger (no keys) | Probes public policy state; donates funds; deploys phishing vault | cannot move vault funds; clients must pin contract ID |
| Compromised owner key | **Everything**: withdraw all, rewrite policies | nothing on-chain — multisig/smart-account owner + monitoring |
| Malicious token (deploy-time) | Lies about transfers, breaks accounting | deployer must verify SAC ID; immutable thereafter |
| Issuer (Circle) | Freeze/clawback of SAC balances per issuer policy | nothing in Leash; a property of USDC/EURC |

## 5. Static checker

`node scripts/audit-static.mjs` — 34 source-level checks (auth
placement, overflow profile, CEI ordering, TTL bumps, event surface,
test-auth mocking, …). On the v2 snapshot: **25 pass, 8 warn, 0
fail**. The 8 warnings map to M1, M2, M5, L1, L2, L7, L8 and the
missing fuzz harness. Re-run it on v3; a new FAIL should block merge.
It is a tripwire against regressions, not a proof of correctness.
(The checker resolves one level of `Self::helper` delegation; a
re-run against the in-flight v3 tree on 13 Dec also gave 25/8/0 —
that is a tripwire result only, **not** a v3 audit.)

## 6. Fuzz / property testing

### 6.1 Implemented now (in `docs/fuzz/`, zero contract changes)

- **`policy-model.mjs`** — faithful JS model of v2 semantics,
  including the M1 reset behavior and check order.
- **`property-tests.mjs`** — seeded (mulberry32, `0x1ea52026`),
  deterministic: 40 sequences × 5,000 random operations
  (deposit/set_policy/revoke/withdraw/pay/time-travel across 4 agents
  and 4 merchants, amounts from −1 to 2¹⁰⁰) with invariants checked
  after **every** operation: conservation of funds, daily cap never
  exceeded, successful pays were allowlisted/unrevoked/unexpired/
  within caps, failed pays move nothing, registry bounds, cross-agent
  isolation. Plus deterministic boundary cases (exact-cap, midnight
  rollover, expiry equality, M1 reset, 64-agent cap).
  **Result 13 Dec 2026: all invariants held; 2,112 successful pays.**
- **`check-testnet-invariants.mjs`** — read-only simulation against
  the live vault: registry size, per-tx ≤ daily, spent ≤ daily,
  owner/token match `deployment.json`. **Result: all pass**
  (2 agents, balance 109.2 testnet USDC at check time).

Honest limit: model tests prove the *spec* is self-consistent. They
cannot prove the Rust implements the spec, and they don't model auth,
TTL/archival, trustlines, or i128 overflow.

### 6.2 Exact tests for the integrator (contract crate, v3)

Add to `contracts/leash-vault/` (dev-dependency `proptest` or
equivalent; keep `mock_all_auths` **off** for the auth tests):

1. **Auth negatives** (use `env.mock_auths` with a stranger, assert
   failure): non-owner `set_policy`, non-owner `revoke`, non-owner
   `withdraw`, stranger `pay` naming a real agent, `deposit` where
   `from` didn't authorize. Also: owner-as-agent and agent-as-owner
   confusion cases.
2. **Property/fuzz harness** mirroring `docs/fuzz/property-tests.mjs`
   invariants I1–I6 against the real contract with a test SAC token,
   random op sequences incl. timestamp jumps; ≥10k cases in CI,
   seed printed on failure.
3. **Boundaries:** amount 0 / −1 on deposit/pay/withdraw; pay exactly
   at per-tx and daily caps; `now == expiry`; pay one second before
   UTC midnight and one after; `per_tx == daily`; expiry `== now`
   rejected in `set_policy`.
4. **Extremes:** caps at `i128::MAX`, `i128::MAX/2 + 1` (L1 panic
   path — after the `checked_add` fix this must be
   `DailyCapExceeded`, not a panic); deposit/withdraw at balance ± 1.
5. **Registry/allowlist:** 64th agent ok, 65th `TooManyAgents`,
   replace-at-cap ok; empty allowlist pays nobody; duplicate
   allowlist entries; (after L2 fix) allowlist at/over the bound.
6. **TTL/archival:** advance ledger sequence past TTL, assert
   archival + restore-then-pay works and rent is charged as
   expected; constructor-bump regression test (M5).
7. **Token edge cases:** merchant without trustline (pay fails
   atomically, counter unchanged); pay to self/owner/vault if
   allowlisted (pin whichever behavior v3 chooses, L5).

## 7. Mainnet gates from this audit

1. Re-audit the v3 diff; re-run `scripts/audit-static.mjs` (0 FAIL).
2. Auth-negative tests + contract-level fuzz (§6.2) green in CI.
3. M1 fixed or explicitly accepted in writing by the owner UX copy.
4. Owner is a multisig or multi-signer smart account (M3), never a
   single hot key, for any vault holding real funds.
5. Reproducible build: rebuilt wasm hash == deployed wasm hash;
   source published/verified (e.g. Stellar Registry) so users can
   check what they're funding.
6. Independent external audit before holding third-party funds or
   marketing the vault as audited. Until then, README wording must
   say "internally reviewed," never "audited" without qualification.
7. TVL ramp: start with caps/balances sized so a total loss is
   survivable; monitoring + incident runbook live first
   (MAINNET-READINESS.md).

## 8. v5 internal review (13 Dec 2026, phase 9)

Scope: the v5 diff only — `pay_agent`, auto top-up, policy version
history/rollback, team roles, merchant reputation, refund requests,
plus the `*_as(caller, ...)` Admin entry points. Internal review by
the implementing agent, **not** an independent audit. All 55 v4 unit
tests still pass unchanged; 13 v5 tests added (68 total).

### Findings / deliberate trade-offs

- **Admin is effectively fully trusted (documented, by design).**
  An Admin cannot call `withdraw`, change multisig/dead-man/roles,
  or configure top-up/reputation/oracle — but policy-setting power
  alone can drain the vault (policy an Admin-controlled agent with
  large caps and an Admin-controlled allowlist, then pay). The
  restrictions limit direct actions and keep an audit trail; they
  do not make Admin safe to grant to a semi-trusted operator.
  Admin actions are also **not** gated by the owner multisig and do
  not refresh the dead-man heartbeat (deliberate delegation; the
  owner path still requires owner + all co-signers). Grant Admin
  only where full operator trust is intended.
- **Watcher/Viewer have zero on-chain power** (read-only registry).
  Any alerts-vs-view distinction is off-chain/dashboard only.
  `get_role(owner)` returns `Admin` (superuser superset) — clients
  must not read that as "owner is merely an admin".
- **`pay_agent` funds leave the vault** into the recipient agent's
  own address. Recipient must be a registered, non-revoked,
  non-expired agent and on the payer's allowlist; payer caps /
  category / USD / hours / threshold / freeze / reputation all
  bind and spend counts on the payer. Above-threshold agent
  payments have no approval queue (`ApprovalRequired`).
- **Auto top-up is a standing SAC allowance** from owner to vault.
  Anyone can trigger execution when due, but funds only ever move
  owner -> vault, bounded by config amount/interval/`max_total`
  and by the allowance the owner granted (amount + expiration
  ledger). Owners must monitor allowance expiry; a lapsed
  allowance makes `execute_topup` fail atomically (state rolls
  back). `spent_total` survives reconfigure/cancel, and
  reconfiguring `max_total` at/below `spent_total` is rejected
  (fixed during this review: the exhausted branch previously
  returned an error after writing `enabled=false`, which would
  have rolled back). `execute_topup` also emits a `deposit` event,
  so deposit indexers count top-ups as deposits (intended).
- **Rollback never un-counts spend.** Snapshots restore caps /
  allowlist / threshold / hours / category caps / expiry / revoked,
  but `spent_today`, `day_bucket`, and category counters keep
  current values; freeze and USD-cap config are not snapshotted.
  History is capped at 16 snapshots/agent (oldest dropped, version
  numbers monotonic). Rolling back to an expired snapshot yields an
  expired policy. Admin rollback is policy power (see Admin note).
- **Reputation is owner-scored only and unscored merchants are
  allowed**, even with a minimum set — the minimum filters scored
  merchants, it is not an allowlist. Flagged merchants are blocked
  on every pay path even with minimum 0, including subscription
  execution (a flagged merchant's subscription stops executing
  until unflagged; missed intervals are then skipped) and
  `pay_agent` recipients. Escrow release is not re-checked (funds
  committed at hold).
- **Refund `ref_hash` is unverified** (opaque reference). A refund
  request can name any amount/merchant, but only the merchant's
  own auth moves merchant funds, so a bogus request cannot extract
  anything. Pending refunds have no expiry (bounded: 64 vault-wide,
  8 per agent; requester/owner can cancel). A refund does not
  decrement the agent's `spent_today` (no spend-refund-respend cap
  bypass). Filing a refund as owner requires owner auth only, not
  multisig co-signers (no funds move at filing).
- **Role check precedes `require_auth`** in `*_as` paths, so
  simulations surface `Unauthorized` for Watcher/Viewer/strangers.
  This leaks nothing private: roles are public via `list_team`.
  Naming an Admin address without its signature still fails auth
  on-chain (proven for Admin-withdraw by a real failed tx; the
  same auth mechanism gates `*_as`).
- **Auth-negative unit tests remain limited** by `mock_all_auths`
  (caller-param role checks are unit-tested; signature enforcement
  is proven on testnet for the Admin-withdraw case, as with v4
  multisig). §6.2 items (contract fuzz, auth negatives with
  `mock_auths`) still apply before mainnet.

### Verified good

- Check order in `pay_agent` mirrors `pay` (auth -> amount -> self
  -> recipient registered/active -> frozen -> common -> reputation
  -> hours -> threshold -> caps -> USD -> balance -> velocity).
- CEI ordering: top-up/refund/rollback state is written before the
  token call; a failed token call rolls the whole tx back.
- Bounds: team <= 32, policy versions <= 16/agent, pending refunds
  <= 64 vault / 8 per agent, reputation score <= 100, top-up
  interval >= 60s. Missed top-up intervals are skipped
  arithmetically (no unbounded loop); `next_due` saturates.
- No new upgrade/admin/pause/sweep surface; plain v2/v3/v4 entry
  points keep exact signatures and owner-only auth.
- Static checker re-run on v5: **24 pass, 8 warn, 0 fail** (34
  checks; checker updated to resolve recursive `Self::` helper
  delegation, which v5's `*_as` refactor requires — earlier 3 FAILs
  were checker false positives, verified by reading the call chain).
