//! Leash — put your AI agents on a leash.
//!
//! A Soroban vault that holds an owner's token (USDC, EURC, any SEP-41)
//! and lets many delegated AI agents spend it, each inside its own
//! on-chain policy. Every rule is enforced by this contract on every
//! payment, so a rogue or prompt-injected agent cannot overspend even
//! if it holds its own key.
//!
//! v2 policy (kept, per agent): per-transaction cap, daily cap, expiry,
//! merchant allowlist, instant revoke, multi-agent isolation (max 64
//! registered agents), owner deposit/withdraw.
//!
//! v3 adds, per agent:
//! * **Owner-approval threshold** — payments *above* the threshold
//!   cannot go through `pay()`; the agent files `request_payment()`,
//!   which stores a pending request on-chain, and only the owner's
//!   `approve_payment()` executes it (re-checking every policy rule at
//!   execution time). The owner can `reject_payment()`, the agent can
//!   `cancel_payment()`, and anyone can `expire_payment()` a request
//!   whose TTL has passed. Threshold 0 disables the feature.
//! * **Office-hours window** — optional UTC hour window
//!   `[start_hour, end_hour)`; `start > end` wraps midnight
//!   (e.g. 22–6). Disabled means 24h.
//! * **Per-category budgets** — the owner maps merchants to categories
//!   (`set_merchant_category`) and each agent policy may carry a daily
//!   cap per category, tracked per agent per UTC day. If an agent has
//!   any category caps, paying an *unmapped* merchant is rejected, so
//!   budgets cannot be bypassed by leaving a merchant unclassified;
//!   a mapped category with no cap for that agent is uncapped (still
//!   bound by per-tx/daily caps).
//!
//! `set_policy()` keeps its exact v2 signature and semantics (defaults:
//! no threshold, no office hours, no category caps) so existing
//! dashboards/agents keep working against a v3 vault; `set_policy_v3()`
//! sets the full policy. Replacing a policy resets that agent's daily
//! and category counters and clears its revoked flag (v2 semantics).
//!
//! Pending requests do **not** reserve budget: caps are fail-fast
//! checked at request time and authoritatively re-checked (and only
//! then counted) at approval time. Two pendings can therefore both
//! look affordable while only the first approval fits; the second
//! approval fails and the request stays pending until it is rejected,
//! cancelled, or expires.
//!
//! Amounts are in the token's smallest unit (USDC/EURC: 7 decimals,
//! so 1.0 = 10_000_000).

#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Bytes,
    BytesN, Env, IntoVal, Symbol, Vec,
};

/// Owner funded the vault. Wire format: topics ("deposit", from), data = amount.
#[contractevent(data_format = "single-value")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Deposit {
    #[topic]
    pub from: Address,
    pub amount: i128,
}

/// Owner created/replaced an agent policy (also reinstates a revoked agent).
/// Wire format: topics ("policy", agent), data = [per_tx_cap, daily_cap, expiry].
/// Unchanged from v2; v3 extras are in the `policyx` event / `get_policy`.
#[contractevent(topics = ["policy"], data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicySet {
    #[topic]
    pub agent: Address,
    pub per_tx_cap: i128,
    pub daily_cap: i128,
    pub expiry: u64,
}

/// v3 policy extras, emitted by `set_policy_v3` alongside `policy`.
/// Wire format: topics ("policyx", agent),
/// data = [approval_threshold, hours_enabled, start_hour, end_hour,
///         category_cap_count]. Category cap details: `get_policy`.
#[contractevent(topics = ["policyx"], data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyExtrasSet {
    #[topic]
    pub agent: Address,
    pub approval_threshold: i128,
    pub hours_enabled: bool,
    pub start_hour: u32,
    pub end_hour: u32,
    pub category_cap_count: u32,
}

/// Owner revoked an agent. Wire format: topics ("revoke", agent).
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Revoke {
    #[topic]
    pub agent: Address,
}

/// An agent paid a merchant inside its own policy (direct `pay()` or an
/// owner-approved pending payment — both emit this exact shape). This
/// is the event merchant servers verify before serving a paid resource;
/// the agent topic identifies which of the vault's agents paid.
/// Wire format: topics ("pay", agent, merchant), data = amount.
#[contractevent(data_format = "single-value")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Pay {
    #[topic]
    pub agent: Address,
    #[topic]
    pub merchant: Address,
    pub amount: i128,
}

/// Owner withdrew vault funds. Wire format: topics ("withdraw", to), data = amount.
#[contractevent(data_format = "single-value")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Withdraw {
    #[topic]
    pub to: Address,
    pub amount: i128,
}

/// Agent filed an above-threshold payment for owner approval; no funds
/// moved yet. Wire format: topics ("pending", agent, merchant),
/// data = [id, amount, expires_at].
#[contractevent(topics = ["pending"], data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaymentRequested {
    #[topic]
    pub agent: Address,
    #[topic]
    pub merchant: Address,
    pub id: u64,
    pub amount: i128,
    pub expires_at: u64,
}

/// Owner approved a pending payment and it executed (a `pay` event is
/// emitted in the same call). Wire format:
/// topics ("approved", agent, merchant), data = [id, amount].
#[contractevent(topics = ["approved"], data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaymentApproved {
    #[topic]
    pub agent: Address,
    #[topic]
    pub merchant: Address,
    pub id: u64,
    pub amount: i128,
}

/// Owner rejected a pending payment; no funds moved.
/// Wire format: topics ("rejected", agent, merchant), data = [id, amount].
#[contractevent(topics = ["rejected"], data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaymentRejected {
    #[topic]
    pub agent: Address,
    #[topic]
    pub merchant: Address,
    pub id: u64,
    pub amount: i128,
}

/// Agent cancelled its own pending payment; no funds moved.
/// Wire format: topics ("cancelled", agent, merchant), data = [id, amount].
#[contractevent(topics = ["cancelled"], data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaymentCancelled {
    #[topic]
    pub agent: Address,
    #[topic]
    pub merchant: Address,
    pub id: u64,
    pub amount: i128,
}

/// A pending payment passed its TTL and was marked expired; no funds
/// moved. Wire format: topics ("expired_req", agent, merchant),
/// data = [id, amount].
#[contractevent(topics = ["expired_req"], data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaymentExpired {
    #[topic]
    pub agent: Address,
    #[topic]
    pub merchant: Address,
    pub id: u64,
    pub amount: i128,
}

/// Owner mapped a merchant to a category (or cleared it with `None`).
/// Wire format: topics ("mcat", merchant), data = category or null.
#[contractevent(topics = ["mcat"], data_format = "single-value")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MerchantCategorySet {
    #[topic]
    pub merchant: Address,
    pub category: Option<Symbol>,
}


/// v4: agent auto-frozen by velocity anomaly rule.
#[contractevent(topics = ["freeze"], data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentFrozen { #[topic] pub agent: Address, pub frozen_until: u64, pub window_count: u32 }
#[contractevent(topics = ["unfreeze"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentUnfrozen { #[topic] pub agent: Address }
#[contractevent(topics = ["multisig"], data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MultisigSet { pub signer_count: u32, pub threshold: u32 }
#[contractevent(topics = ["deadman"], data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DeadmanSet { pub backup: Option<Address>, pub inactivity_secs: u64 }
#[contractevent(topics = ["deadman_trig"], data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DeadmanTriggered { pub backup: Address, pub amount: i128 }
#[contractevent(topics = ["sub_created"], data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SubscriptionCreated { #[topic] pub agent: Address, #[topic] pub merchant: Address, pub id: u64, pub amount: i128, pub interval_secs: u64 }
#[contractevent(topics = ["sub_paid"], data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SubscriptionPaid { #[topic] pub agent: Address, #[topic] pub merchant: Address, pub id: u64, pub amount: i128, pub next_due: u64 }
#[contractevent(topics = ["escrow_hold"], data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowHeld { #[topic] pub agent: Address, #[topic] pub merchant: Address, pub id: u64, pub amount: i128, pub release_after: u64 }
#[contractevent(topics = ["escrow_rel"], data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowReleased { #[topic] pub agent: Address, #[topic] pub merchant: Address, pub id: u64, pub amount: i128 }
#[contractevent(topics = ["escrow_ref"], data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowRefunded { #[topic] pub agent: Address, pub id: u64, pub amount: i128 }
#[contractevent(topics = ["link_created"], data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BudgetLinkCreated { #[topic] pub agent: Address, #[topic] pub merchant: Address, pub id: u64, pub amount: i128, pub expiry: u64 }
#[contractevent(topics = ["link_redeemed"], data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BudgetLinkRedeemed { #[topic] pub agent: Address, #[topic] pub merchant: Address, pub id: u64, pub amount: i128 }

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidAmount = 3,
    NoPolicy = 4,
    Revoked = 5,
    Expired = 6,
    PerTxCapExceeded = 7,
    DailyCapExceeded = 8,
    MerchantNotAllowed = 9,
    InsufficientBalance = 10,
    InvalidPolicy = 11,
    TooManyAgents = 12,
    /// `pay()` amount is above the agent's approval threshold; the
    /// agent must use `request_payment()` instead.
    ApprovalRequired = 13,
    /// `request_payment()` amount is at/below the threshold (or the
    /// threshold is disabled); the agent should just use `pay()`.
    ApprovalNotRequired = 14,
    /// Current UTC hour is outside the agent's office-hours window.
    OutsideOfficeHours = 15,
    /// Payment would exceed the agent's daily cap for the merchant's
    /// category.
    CategoryCapExceeded = 16,
    /// Agent has category caps but this merchant has no category
    /// mapping, so the payment cannot be budgeted.
    MerchantUncategorized = 17,
    PendingNotFound = 18,
    /// Pending request exists but is already approved/rejected/
    /// cancelled/expired.
    PendingNotPending = 19,
    /// Pending request's TTL has passed; it can no longer be approved.
    PendingExpired = 20,
    /// `expire_payment()` called before the TTL has passed.
    PendingNotExpired = 21,
    TooManyPending = 22,
    /// Malformed request (TTL out of bounds, cancelling another
    /// agent's request, ...).
    InvalidRequest = 23,
    Frozen = 24, UsdCapExceeded = 25, OracleStale = 26, OracleUnavailable = 27,
    DeadmanNotDue = 28, DeadmanNotSet = 29, SubscriptionNotFound = 30,
    SubscriptionNotDue = 31, SubscriptionInactive = 32, EscrowNotFound = 33,
    EscrowNotHeld = 34, EscrowNotReleasable = 35, BudgetLinkNotFound = 36,
    BudgetLinkRedeemed = 37, BudgetLinkExpired = 38, InvalidCode = 39,
    InvalidConfig = 40,
}

/// One per-category daily budget inside an agent policy.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CategoryCap {
    pub category: Symbol,
    /// Max total per UTC day for merchants in this category.
    pub daily_cap: i128,
}

/// Spending policy for one agent. Stored per agent address in
/// persistent storage, so each agent's caps, counters, expiry,
/// allowlist, and revoked flag are fully independent.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    /// Max amount for a single payment.
    pub per_tx_cap: i128,
    /// Max total amount per UTC day.
    pub daily_cap: i128,
    /// Amount already spent in the current day window.
    pub spent_today: i128,
    /// Day bucket (ledger_timestamp / 86_400) that `spent_today` belongs to.
    pub day_bucket: u64,
    /// Unix timestamp after which the agent may no longer pay.
    pub expiry: u64,
    /// Instant kill switch, set by the owner.
    pub revoked: bool,
    /// Merchants the agent is allowed to pay.
    pub allowlist: Vec<Address>,
    /// v3: payments strictly above this need owner approval.
    /// 0 = disabled (every in-cap payment goes through `pay()`).
    pub approval_threshold: i128,
    /// v3: whether the office-hours window applies.
    pub hours_enabled: bool,
    /// v3: window start UTC hour, 0–23, inclusive.
    pub start_hour: u32,
    /// v3: window end UTC hour, 0–23, exclusive. `start > end` wraps
    /// midnight. `start == end` is invalid while enabled (disable
    /// hours for 24h access).
    pub end_hour: u32,
    /// v3: per-category daily budgets (may be empty).
    pub category_caps: Vec<CategoryCap>,
}

/// Lifecycle of an above-threshold payment request.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PendingStatus {
    Pending,
    Approved,
    Rejected,
    Cancelled,
    Expired,
}

/// An above-threshold payment awaiting the owner's decision. Stored
/// forever (audit trail); only `Pending` ones are in the active list.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingPayment {
    pub id: u64,
    pub agent: Address,
    pub merchant: Address,
    pub amount: i128,
    pub created_at: u64,
    /// Unix timestamp at/after which approval is impossible.
    pub expires_at: u64,
    pub status: PendingStatus,
}

/// Per-agent per-category spend counter for one UTC day bucket.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CategorySpend {
    pub spent_today: i128,
    pub day_bucket: u64,
}


#[contracttype] #[derive(Clone, Debug, Eq, PartialEq)]
pub struct FreezeConfig { pub max_count: u32, pub window_secs: u64, pub freeze_secs: u64 }
#[contracttype] #[derive(Clone, Debug, Eq, PartialEq)]
pub struct FreezeState { pub window_start: u64, pub window_count: u32, pub frozen_until: u64 }
#[contracttype] #[derive(Clone, Debug, Eq, PartialEq)]
pub struct UsdCaps { pub per_tx_usd: i128, pub daily_usd: i128 }
#[contracttype] #[derive(Clone, Debug, Eq, PartialEq)]
pub struct OracleConfig { pub oracle: Option<Address>, pub asset: Symbol }
/// SEP-40 oracle asset / price shapes.
#[contracttype] #[derive(Clone, Debug, Eq, PartialEq)]
pub enum OracleAsset { Stellar(Address), Other(Symbol) }
#[contracttype] #[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData { pub price: i128, pub timestamp: u64 }
#[contracttype] #[derive(Clone, Debug, Eq, PartialEq)]
pub struct MultisigConfig { pub signers: Vec<Address>, pub threshold: u32 }
#[contracttype] #[derive(Clone, Debug, Eq, PartialEq)]
pub struct DeadmanConfig { pub backup: Option<Address>, pub inactivity_secs: u64, pub last_heartbeat: u64 }
#[contracttype] #[derive(Clone, Debug, Eq, PartialEq)]
pub struct Subscription { pub id: u64, pub agent: Address, pub merchant: Address, pub amount: i128, pub interval_secs: u64, pub next_due: u64, pub expiry: u64, pub active: bool }
#[contracttype] #[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum EscrowStatus { Held, Released, Refunded }
#[contracttype] #[derive(Clone, Debug, Eq, PartialEq)]
pub struct Escrow { pub id: u64, pub agent: Address, pub merchant: Address, pub amount: i128, pub release_after: u64, pub expiry: u64, pub status: EscrowStatus }
#[contracttype] #[derive(Clone, Debug, Eq, PartialEq)]
pub struct BudgetLink { pub id: u64, pub agent: Address, pub merchant: Address, pub amount: i128, pub expiry: u64, pub code_hash: BytesN<32>, pub redeemed: bool }

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Owner,
    Token,
    /// Registry of every agent that has (or had) a policy, in the
    /// order policies were first set. Lets dashboards enumerate the
    /// vault's agents without trusting an off-chain list.
    Agents,
    Policy(Address),
    /// Owner-set merchant -> category mapping (vault-wide).
    MerchantCategory(Address),
    /// Per-agent category spend counter.
    CategorySpend(Address, Symbol),
    /// Next pending-payment id to hand out (starts at 1).
    NextPendingId,
    /// Ids of requests still in `Pending` status (bounded).
    PendingIds,
    Pending(u64),
    FreezeConfig(Address), FreezeState(Address), UsdCaps(Address),
    OracleConfig, Multisig, Deadman, EscrowReserved,
    NextSubId, SubIds, Subscription(u64),
    NextEscrowId, EscrowIds, Escrow(u64),
    NextLinkId, LinkIds, BudgetLink(u64),
}

const DAY_SECS: u64 = 86_400;
/// Registry bound: keeps the instance-storage agent list (and
/// `get_all_policies`) a sane size. Replacing an existing agent's
/// policy never counts against it.
const MAX_AGENTS: u32 = 64;
/// Category budgets per agent policy.
const MAX_CATEGORY_CAPS: u32 = 16;
/// Simultaneously pending approval requests, vault-wide / per agent.
const MAX_PENDING: u32 = 64;
const MAX_PENDING_PER_AGENT: u32 = 8;
/// Pending-request TTL bounds (agent-chosen at request time).
const MIN_PENDING_TTL_SECS: u64 = 60;
const MAX_PENDING_TTL_SECS: u64 = 7 * DAY_SECS;
/// Storage TTL maintenance (~5s ledgers): bump when below ~5.8 days
/// of life, extend to ~29 days, on every state-changing call.
const TTL_THRESHOLD: u32 = 100_000;
const TTL_EXTEND_TO: u32 = 500_000;

#[contract]
pub struct LeashVault;

#[contractimpl]
impl LeashVault {
    /// Deploy-time setup: who owns the vault and which SEP-41 token it holds.
    pub fn __constructor(env: Env, owner: Address, token: Address) {
        if env.storage().instance().has(&DataKey::Owner) {
            panic!("already initialized");
        }
        env.storage().instance().set(&DataKey::Owner, &owner);
        env.storage().instance().set(&DataKey::Token, &token);
        env.storage()
            .instance()
            .set(&DataKey::Agents, &Vec::<Address>::new(&env));
        env.storage()
            .instance()
            .set(&DataKey::NextPendingId, &1u64);
        env.storage()
            .instance()
            .set(&DataKey::PendingIds, &Vec::<u64>::new(&env));
    }

    pub fn owner(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&DataKey::Owner)
            .expect("not initialized")
    }

    pub fn token(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&DataKey::Token)
            .expect("not initialized")
    }

    /// Token balance currently held by the vault (shared by all agents).
    pub fn balance(env: Env) -> i128 {
        let token_id = Self::token(env.clone());
        token::Client::new(&env, &token_id).balance(&env.current_contract_address())
    }

    /// Funds reserved by held escrows (not spendable/withdrawable).
    pub fn escrow_reserved(env: Env) -> i128 {
        env.storage().instance().get(&DataKey::EscrowReserved).unwrap_or(0)
    }
    /// Balance minus escrow reservations.
    pub fn available_balance(env: Env) -> i128 {
        Self::balance(env.clone()) - Self::escrow_reserved(env)
    }

    /// Owner funds the vault. Pulls `amount` from `from` (must authorize).
    pub fn deposit(env: Env, from: Address, amount: i128) -> Result<(), Error> {
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        from.require_auth();
        Self::bump_instance(&env);
        let token_id = Self::token(env.clone());
        token::Client::new(&env, &token_id).transfer(
            &from,
            &env.current_contract_address(),
            &amount,
        );
        Deposit { from, amount }.publish(&env);
        Ok(())
    }

    /// Owner creates or replaces one agent's policy (v2 signature,
    /// unchanged): no approval threshold, no office hours, no category
    /// caps. See `set_policy_v3` for the full v3 policy.
    pub fn set_policy(
        env: Env,
        agent: Address,
        per_tx_cap: i128,
        daily_cap: i128,
        expiry: u64,
        allowlist: Vec<Address>,
    ) -> Result<(), Error> {
        Self::set_policy_internal(
            &env,
            agent,
            per_tx_cap,
            daily_cap,
            expiry,
            allowlist,
            0,
            false,
            0,
            0,
            Vec::new(&env),
            false,
        )
    }

    /// Owner creates or replaces one agent's full v3 policy.
    ///
    /// * `approval_threshold`: 0 disables owner approval; otherwise
    ///   payments strictly above it must go through
    ///   `request_payment` + owner `approve_payment`. Must be below
    ///   `per_tx_cap` (a threshold at/above the per-tx cap could never
    ///   trigger, so it is rejected as a configuration error).
    /// * `hours_enabled` + `start_hour`/`end_hour` (UTC, 0–23):
    ///   payments only execute inside `[start, end)`; `start > end`
    ///   wraps midnight; `start == end` while enabled is invalid.
    /// * `category_caps`: per-category daily budgets; each cap must be
    ///   positive and no larger than `daily_cap`, categories unique.
    ///
    /// Other agents are untouched. Replacing a policy resets that
    /// agent's daily + category counters and clears its revoked flag,
    /// so this is also how a revoked agent is reinstated. First-time
    /// agents join the registry (bounded by MAX_AGENTS). Pending
    /// requests of the agent survive a policy replacement but are
    /// re-validated against the new policy at approval time.
    #[allow(clippy::too_many_arguments)]
    pub fn set_policy_v3(
        env: Env,
        agent: Address,
        per_tx_cap: i128,
        daily_cap: i128,
        expiry: u64,
        allowlist: Vec<Address>,
        approval_threshold: i128,
        hours_enabled: bool,
        start_hour: u32,
        end_hour: u32,
        category_caps: Vec<CategoryCap>,
    ) -> Result<(), Error> {
        Self::set_policy_internal(
            &env,
            agent,
            per_tx_cap,
            daily_cap,
            expiry,
            allowlist,
            approval_threshold,
            hours_enabled,
            start_hour,
            end_hour,
            category_caps,
            true,
        )
    }

    /// Owner maps a merchant to a budget category, or clears the
    /// mapping with `None`. Vault-wide (all agents share the mapping;
    /// caps and counters are per agent). Mapping a merchant does not
    /// add it to any agent's allowlist.
    pub fn set_merchant_category(
        env: Env,
        merchant: Address,
        category: Option<Symbol>,
    ) -> Result<(), Error> {
        Self::require_owner_auth(&env);
        Self::bump_instance(&env);
        let key = DataKey::MerchantCategory(merchant.clone());
        match &category {
            Some(cat) => {
                env.storage().persistent().set(&key, cat);
                env.storage()
                    .persistent()
                    .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
            }
            None => env.storage().persistent().remove(&key),
        }
        MerchantCategorySet { merchant, category }.publish(&env);
        Ok(())
    }

    pub fn get_merchant_category(env: Env, merchant: Address) -> Option<Symbol> {
        env.storage()
            .persistent()
            .get(&DataKey::MerchantCategory(merchant))
    }

    /// Owner instantly revokes one agent. Takes effect on that agent's
    /// next pay()/request/approval; every other agent keeps paying
    /// normally. The agent's pending requests stay pending but can no
    /// longer be approved unless the agent is reinstated first.
    pub fn revoke(env: Env, agent: Address) -> Result<(), Error> {
        Self::require_owner_auth(&env);
        Self::bump_instance(&env);
        let key = DataKey::Policy(agent.clone());
        let mut policy: Policy = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::NoPolicy)?;
        policy.revoked = true;
        env.storage().persistent().set(&key, &policy);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        Revoke { agent }.publish(&env);
        Ok(())
    }

    pub fn get_policy(env: Env, agent: Address) -> Option<Policy> {
        env.storage().persistent().get(&DataKey::Policy(agent))
    }

    /// Every agent ever given a policy on this vault, in registration
    /// order (revoked/expired agents stay listed; check their policy).
    pub fn get_agents(env: Env) -> Vec<Address> {
        env.storage()
            .instance()
            .get(&DataKey::Agents)
            .unwrap_or_else(|| Vec::new(&env))
    }

    /// All registered agents with their current policies, in
    /// registration order. One call for dashboards and owner tooling.
    pub fn get_all_policies(env: Env) -> Vec<(Address, Policy)> {
        let agents = Self::get_agents(env.clone());
        let mut out = Vec::new(&env);
        for agent in agents.iter() {
            if let Some(policy) = Self::get_policy(env.clone(), agent.clone()) {
                out.push_back((agent, policy));
            }
        }
        out
    }

    /// Effective amount this agent has spent today (UTC) in one
    /// category: 0 if the stored counter belongs to a previous day.
    pub fn get_category_spend(env: Env, agent: Address, category: Symbol) -> i128 {
        let today = env.ledger().timestamp() / DAY_SECS;
        match env
            .storage()
            .persistent()
            .get::<_, CategorySpend>(&DataKey::CategorySpend(agent, category))
        {
            Some(spend) if spend.day_bucket == today => spend.spent_today,
            _ => 0,
        }
    }

    /// An agent pays a merchant directly. Every rule of *that agent's*
    /// policy is checked here, on-chain, before any token moves. This
    /// is the leash. Amounts above the approval threshold are refused
    /// with `ApprovalRequired` — use `request_payment` for those.
    pub fn pay(env: Env, agent: Address, merchant: Address, amount: i128) -> Result<(), Error> {
        agent.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let mut policy = Self::load_policy(&env, &agent)?;
        let now = env.ledger().timestamp();
        Self::check_frozen(&env, &agent, now)?;
        Self::check_common(&policy, &merchant, amount, now)?;
        Self::check_office_hours(&policy, now)?;
        if policy.approval_threshold > 0 && amount > policy.approval_threshold {
            return Err(Error::ApprovalRequired);
        }
        let category = Self::check_caps(&env, &agent, &policy, &merchant, amount, now)?;
        Self::check_usd_caps(&env, &agent, &policy, amount, now)?;
        if amount > Self::available_balance(env.clone()) {
            return Err(Error::InsufficientBalance);
        }
        // Velocity anomaly gate: exceeding max payments/window freezes
        // the agent. This call succeeds (so the freeze persists) but
        // no funds move and no pay event is emitted.
        if Self::velocity_gate(&env, &agent, now) {
            return Ok(());
        }
        Self::execute(&env, &agent, &merchant, amount, &mut policy, category, now);
        Ok(())
    }

    /// Agent files an above-threshold payment for owner approval.
    /// Returns the pending request id. No funds move and no budget is
    /// reserved; policy, allowlist, per-tx, daily, and category rules
    /// are fail-fast checked now and authoritatively re-checked when
    /// the owner approves. Office hours and vault balance are only
    /// checked at execution, so a request can be queued outside office
    /// hours (or before the owner tops up) and approved later, within
    /// `ttl_secs` (60s – 7 days).
    pub fn request_payment(
        env: Env,
        agent: Address,
        merchant: Address,
        amount: i128,
        ttl_secs: u64,
    ) -> Result<u64, Error> {
        agent.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if !(MIN_PENDING_TTL_SECS..=MAX_PENDING_TTL_SECS).contains(&ttl_secs) {
            return Err(Error::InvalidRequest);
        }
        let policy = Self::load_policy(&env, &agent)?;
        let now = env.ledger().timestamp();
        Self::check_common(&policy, &merchant, amount, now)?;
        if policy.approval_threshold == 0 || amount <= policy.approval_threshold {
            return Err(Error::ApprovalNotRequired);
        }
        // Fail fast on budgets (no reservation; re-checked on approve).
        Self::check_caps(&env, &agent, &policy, &merchant, amount, now)?;

        let mut ids = Self::pending_ids(&env);
        if ids.len() >= MAX_PENDING {
            return Err(Error::TooManyPending);
        }
        let mut mine = 0u32;
        for id in ids.iter() {
            if let Some(p) = Self::get_pending(env.clone(), id) {
                if p.agent == agent {
                    mine += 1;
                }
            }
        }
        if mine >= MAX_PENDING_PER_AGENT {
            return Err(Error::TooManyPending);
        }

        let id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextPendingId)
            .unwrap_or(1);
        let pending = PendingPayment {
            id,
            agent: agent.clone(),
            merchant: merchant.clone(),
            amount,
            created_at: now,
            expires_at: now + ttl_secs,
            status: PendingStatus::Pending,
        };
        let key = DataKey::Pending(id);
        env.storage().persistent().set(&key, &pending);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.storage()
            .instance()
            .set(&DataKey::NextPendingId, &(id + 1));
        ids.push_back(id);
        env.storage().instance().set(&DataKey::PendingIds, &ids);
        Self::bump_instance(&env);
        PaymentRequested {
            agent,
            merchant,
            id,
            amount,
            expires_at: pending.expires_at,
        }
        .publish(&env);
        Ok(id)
    }

    /// Owner approves a pending payment: every policy rule is
    /// re-checked against current state (revocation, policy expiry,
    /// per-tx cap, allowlist, office hours, daily + category caps,
    /// vault balance) and only then do funds move and counters count.
    /// If any check fails the request stays pending, so the owner can
    /// fix the policy/top up and retry, or reject it.
    pub fn approve_payment(env: Env, id: u64) -> Result<(), Error> {
        Self::require_owner_auth(&env);
        let mut pending = Self::load_pending(&env, id)?;
        let now = env.ledger().timestamp();
        if now >= pending.expires_at {
            return Err(Error::PendingExpired);
        }
        let mut policy = Self::load_policy(&env, &pending.agent)?;
        Self::check_common(&policy, &pending.merchant, pending.amount, now)?;
        Self::check_office_hours(&policy, now)?;
        let category = Self::check_caps(
            &env,
            &pending.agent,
            &policy,
            &pending.merchant,
            pending.amount,
            now,
        )?;
        Self::check_frozen(&env, &pending.agent, now)?;
        Self::check_usd_caps(&env, &pending.agent, &policy, pending.amount, now)?;
        if pending.amount > Self::available_balance(env.clone()) {
            return Err(Error::InsufficientBalance);
        }
        Self::execute(
            &env,
            &pending.agent.clone(),
            &pending.merchant.clone(),
            pending.amount,
            &mut policy,
            category,
            now,
        );
        pending.status = PendingStatus::Approved;
        Self::store_pending(&env, &pending);
        Self::remove_pending_id(&env, id);
        PaymentApproved {
            agent: pending.agent,
            merchant: pending.merchant,
            id,
            amount: pending.amount,
        }
        .publish(&env);
        Ok(())
    }

    /// Owner rejects a pending payment. No funds move, no budget is
    /// counted. Allowed even after the TTL has passed (the owner's
    /// decision wins over expiry bookkeeping).
    pub fn reject_payment(env: Env, id: u64) -> Result<(), Error> {
        Self::require_owner_auth(&env);
        let mut pending = Self::load_pending(&env, id)?;
        pending.status = PendingStatus::Rejected;
        Self::store_pending(&env, &pending);
        Self::remove_pending_id(&env, id);
        Self::bump_instance(&env);
        PaymentRejected {
            agent: pending.agent,
            merchant: pending.merchant,
            id,
            amount: pending.amount,
        }
        .publish(&env);
        Ok(())
    }

    /// Agent cancels its own pending payment. No funds move.
    pub fn cancel_payment(env: Env, agent: Address, id: u64) -> Result<(), Error> {
        agent.require_auth();
        let mut pending = Self::load_pending(&env, id)?;
        if pending.agent != agent {
            return Err(Error::InvalidRequest);
        }
        pending.status = PendingStatus::Cancelled;
        Self::store_pending(&env, &pending);
        Self::remove_pending_id(&env, id);
        Self::bump_instance(&env);
        PaymentCancelled {
            agent: pending.agent,
            merchant: pending.merchant,
            id,
            amount: pending.amount,
        }
        .publish(&env);
        Ok(())
    }

    /// Anyone marks a pending payment expired once its TTL has passed
    /// (housekeeping; approval is already impossible by then).
    pub fn expire_payment(env: Env, id: u64) -> Result<(), Error> {
        let mut pending = Self::load_pending(&env, id)?;
        if env.ledger().timestamp() < pending.expires_at {
            return Err(Error::PendingNotExpired);
        }
        pending.status = PendingStatus::Expired;
        Self::store_pending(&env, &pending);
        Self::remove_pending_id(&env, id);
        Self::bump_instance(&env);
        PaymentExpired {
            agent: pending.agent,
            merchant: pending.merchant,
            id,
            amount: pending.amount,
        }
        .publish(&env);
        Ok(())
    }

    pub fn get_pending(env: Env, id: u64) -> Option<PendingPayment> {
        env.storage().persistent().get(&DataKey::Pending(id))
    }

    /// All requests still awaiting a decision, oldest first. One call
    /// for the owner's approval inbox.
    pub fn get_pending_payments(env: Env) -> Vec<PendingPayment> {
        let mut out = Vec::new(&env);
        for id in Self::pending_ids(&env).iter() {
            if let Some(p) = Self::get_pending(env.clone(), id) {
                out.push_back(p);
            }
        }
        out
    }

    // ================= v4 =================
    /// Owner sets velocity auto-freeze rule for an agent (max_count 0 disables).
    pub fn set_freeze_config(env: Env, agent: Address, max_count: u32, window_secs: u64, freeze_secs: u64) -> Result<(), Error> {
        Self::require_owner_auth(&env);
        if max_count > 0 && (window_secs == 0 || freeze_secs == 0) { return Err(Error::InvalidConfig); }
        let key = DataKey::FreezeConfig(agent);
        env.storage().persistent().set(&key, &FreezeConfig { max_count, window_secs, freeze_secs });
        env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(())
    }
    pub fn get_freeze_config(env: Env, agent: Address) -> Option<FreezeConfig> {
        env.storage().persistent().get(&DataKey::FreezeConfig(agent))
    }
    pub fn get_freeze_state(env: Env, agent: Address) -> Option<FreezeState> {
        env.storage().persistent().get(&DataKey::FreezeState(agent))
    }
    pub fn unfreeze(env: Env, agent: Address) -> Result<(), Error> {
        Self::require_owner_auth(&env);
        let key = DataKey::FreezeState(agent.clone());
        env.storage().persistent().set(&key, &FreezeState { window_start: env.ledger().timestamp(), window_count: 0, frozen_until: 0 });
        env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        AgentUnfrozen { agent }.publish(&env);
        Ok(())
    }
    /// Owner sets SEP-40 oracle (None disables USD caps) + asset symbol (e.g. USDC).
    pub fn set_oracle(env: Env, oracle: Option<Address>, asset: Symbol) -> Result<(), Error> {
        Self::require_owner_auth(&env);
        env.storage().instance().set(&DataKey::OracleConfig, &OracleConfig { oracle, asset });
        Ok(())
    }
    pub fn get_oracle(env: Env) -> Option<OracleConfig> { env.storage().instance().get(&DataKey::OracleConfig) }
    /// Per-agent USD caps, 7-decimal USD (0 = that cap disabled).
    pub fn set_usd_caps(env: Env, agent: Address, per_tx_usd: i128, daily_usd: i128) -> Result<(), Error> {
        Self::require_owner_auth(&env);
        if per_tx_usd < 0 || daily_usd < 0 || (per_tx_usd > 0 && daily_usd > 0 && per_tx_usd > daily_usd) { return Err(Error::InvalidConfig); }
        let key = DataKey::UsdCaps(agent);
        env.storage().persistent().set(&key, &UsdCaps { per_tx_usd, daily_usd });
        env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(())
    }
    pub fn get_usd_caps(env: Env, agent: Address) -> Option<UsdCaps> {
        env.storage().persistent().get(&DataKey::UsdCaps(agent))
    }
    /// Co-signer multi-sig: owner plus ALL listed co-signers must
    /// authorize sensitive owner actions (N-of-N; threshold must equal
    /// signer count). Empty signers + threshold 0 disables.
    pub fn set_multisig(env: Env, signers: Vec<Address>, threshold: u32) -> Result<(), Error> {
        Self::require_owner_auth(&env);
        if threshold != signers.len() || signers.len() > 8 { return Err(Error::InvalidConfig); }
        let owner = Self::owner(env.clone());
        for s in signers.iter() { if s == owner { return Err(Error::InvalidConfig); } }
        let count = signers.len();
        env.storage().instance().set(&DataKey::Multisig, &MultisigConfig { signers, threshold });
        MultisigSet { signer_count: count, threshold }.publish(&env);
        Ok(())
    }
    pub fn get_multisig(env: Env) -> Option<MultisigConfig> { env.storage().instance().get(&DataKey::Multisig) }
    /// Dead-man switch: if owner heartbeat lapses, anyone can send the
    /// full vault balance to backup. Owner actions refresh heartbeat.
    pub fn set_deadman(env: Env, backup: Option<Address>, inactivity_secs: u64) -> Result<(), Error> {
        Self::require_owner_auth(&env);
        if backup.is_some() && inactivity_secs < 60 { return Err(Error::InvalidConfig); }
        let now = env.ledger().timestamp();
        env.storage().instance().set(&DataKey::Deadman, &DeadmanConfig { backup: backup.clone(), inactivity_secs, last_heartbeat: now });
        DeadmanSet { backup, inactivity_secs }.publish(&env);
        Ok(())
    }
    pub fn get_deadman(env: Env) -> Option<DeadmanConfig> { env.storage().instance().get(&DataKey::Deadman) }
    pub fn heartbeat(env: Env) -> Result<(), Error> { Self::require_owner_auth(&env); Ok(()) }
    pub fn trigger_deadman(env: Env) -> Result<(), Error> {
        let cfg: DeadmanConfig = env.storage().instance().get(&DataKey::Deadman).ok_or(Error::DeadmanNotSet)?;
        let backup = cfg.backup.clone().ok_or(Error::DeadmanNotSet)?;
        let now = env.ledger().timestamp();
        if now < cfg.last_heartbeat + cfg.inactivity_secs { return Err(Error::DeadmanNotDue); }
        let amount = Self::balance(env.clone());
        env.storage().instance().set(&DataKey::EscrowReserved, &0i128);
        env.storage().instance().set(&DataKey::Deadman, &DeadmanConfig { backup: None, inactivity_secs: cfg.inactivity_secs, last_heartbeat: now });
        if amount > 0 {
            let token_id = Self::token(env.clone());
            token::Client::new(&env, &token_id).transfer(&env.current_contract_address(), &backup, &amount);
        }
        DeadmanTriggered { backup, amount }.publish(&env);
        Ok(())
    }
    /// Owner creates a recurring subscription; execution still obeys
    /// the agent policy (caps/hours/freeze/USD/allowlist).
    pub fn create_subscription(env: Env, agent: Address, merchant: Address, amount: i128, interval_secs: u64, first_due: u64, expiry: u64) -> Result<u64, Error> {
        Self::require_owner_auth(&env);
        if amount <= 0 || interval_secs < 60 || expiry <= first_due { return Err(Error::InvalidConfig); }
        let id: u64 = env.storage().instance().get(&DataKey::NextSubId).unwrap_or(1);
        let sub = Subscription { id, agent: agent.clone(), merchant: merchant.clone(), amount, interval_secs, next_due: first_due, expiry, active: true };
        let key = DataKey::Subscription(id);
        env.storage().persistent().set(&key, &sub);
        env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.storage().instance().set(&DataKey::NextSubId, &(id + 1));
        let mut ids: Vec<u64> = env.storage().instance().get(&DataKey::SubIds).unwrap_or_else(|| Vec::new(&env));
        ids.push_back(id); env.storage().instance().set(&DataKey::SubIds, &ids);
        SubscriptionCreated { agent, merchant, id, amount, interval_secs }.publish(&env);
        Ok(id)
    }
    pub fn get_subscription(env: Env, id: u64) -> Option<Subscription> { env.storage().persistent().get(&DataKey::Subscription(id)) }
    pub fn get_subscriptions(env: Env) -> Vec<Subscription> {
        let mut out = Vec::new(&env);
        let ids: Vec<u64> = env.storage().instance().get(&DataKey::SubIds).unwrap_or_else(|| Vec::new(&env));
        for id in ids.iter() { if let Some(s) = Self::get_subscription(env.clone(), id) { out.push_back(s); } }
        out
    }
    pub fn cancel_subscription(env: Env, id: u64) -> Result<(), Error> {
        Self::require_owner_auth(&env);
        let mut sub = Self::get_subscription(env.clone(), id).ok_or(Error::SubscriptionNotFound)?;
        sub.active = false;
        let key = DataKey::Subscription(id);
        env.storage().persistent().set(&key, &sub);
        env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        Ok(())
    }
    /// Anyone executes a due subscription (keeper-friendly).
    pub fn execute_subscription(env: Env, id: u64) -> Result<(), Error> {
        let mut sub = Self::get_subscription(env.clone(), id).ok_or(Error::SubscriptionNotFound)?;
        if !sub.active { return Err(Error::SubscriptionInactive); }
        let now = env.ledger().timestamp();
        if now < sub.next_due { return Err(Error::SubscriptionNotDue); }
        if now >= sub.expiry { return Err(Error::Expired); }
        Self::check_frozen(&env, &sub.agent, now)?;
        let mut policy = Self::load_policy(&env, &sub.agent)?;
        Self::check_common(&policy, &sub.merchant, sub.amount, now)?;
        Self::check_office_hours(&policy, now)?;
        let category = Self::check_caps(&env, &sub.agent, &policy, &sub.merchant, sub.amount, now)?;
        Self::check_usd_caps(&env, &sub.agent, &policy, sub.amount, now)?;
        if sub.amount > Self::available_balance(env.clone()) { return Err(Error::InsufficientBalance); }
        Self::execute(&env, &sub.agent.clone(), &sub.merchant.clone(), sub.amount, &mut policy, category, now);
        while sub.next_due <= now { sub.next_due += sub.interval_secs; }
        let key = DataKey::Subscription(id);
        env.storage().persistent().set(&key, &sub);
        env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        SubscriptionPaid { agent: sub.agent, merchant: sub.merchant, id, amount: sub.amount, next_due: sub.next_due }.publish(&env);
        Ok(())
    }
    /// Agent holds funds in escrow: budgets counted now, funds reserved
    /// in vault until release (to merchant) or refund (back to pool).
    pub fn escrow_hold(env: Env, agent: Address, merchant: Address, amount: i128, release_after: u64, expiry: u64) -> Result<u64, Error> {
        agent.require_auth();
        if amount <= 0 || expiry <= release_after { return Err(Error::InvalidConfig); }
        let now = env.ledger().timestamp();
        Self::check_frozen(&env, &agent, now)?;
        let mut policy = Self::load_policy(&env, &agent)?;
        Self::check_common(&policy, &merchant, amount, now)?;
        Self::check_office_hours(&policy, now)?;
        let category = Self::check_caps(&env, &agent, &policy, &merchant, amount, now)?;
        Self::check_usd_caps(&env, &agent, &policy, amount, now)?;
        if amount > Self::available_balance(env.clone()) { return Err(Error::InsufficientBalance); }
        Self::count_spend(&env, &agent, amount, &mut policy, category, now);
        env.storage().instance().set(&DataKey::EscrowReserved, &(Self::escrow_reserved(env.clone()) + amount));
        let id: u64 = env.storage().instance().get(&DataKey::NextEscrowId).unwrap_or(1);
        let esc = Escrow { id, agent: agent.clone(), merchant: merchant.clone(), amount, release_after, expiry, status: EscrowStatus::Held };
        let key = DataKey::Escrow(id);
        env.storage().persistent().set(&key, &esc);
        env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.storage().instance().set(&DataKey::NextEscrowId, &(id + 1));
        let mut ids: Vec<u64> = env.storage().instance().get(&DataKey::EscrowIds).unwrap_or_else(|| Vec::new(&env));
        ids.push_back(id); env.storage().instance().set(&DataKey::EscrowIds, &ids);
        EscrowHeld { agent, merchant, id, amount, release_after }.publish(&env);
        Ok(id)
    }
    pub fn get_escrow(env: Env, id: u64) -> Option<Escrow> { env.storage().persistent().get(&DataKey::Escrow(id)) }
    pub fn get_escrows(env: Env) -> Vec<Escrow> {
        let mut out = Vec::new(&env);
        let ids: Vec<u64> = env.storage().instance().get(&DataKey::EscrowIds).unwrap_or_else(|| Vec::new(&env));
        for id in ids.iter() { if let Some(e) = Self::get_escrow(env.clone(), id) { out.push_back(e); } }
        out
    }
    /// Owner releases anytime; anyone after release_after.
    pub fn escrow_release(env: Env, id: u64) -> Result<(), Error> {
        let mut esc = Self::get_escrow(env.clone(), id).ok_or(Error::EscrowNotFound)?;
        if esc.status != EscrowStatus::Held { return Err(Error::EscrowNotHeld); }
        if env.ledger().timestamp() < esc.release_after { Self::require_owner_auth(&env); }
        esc.status = EscrowStatus::Released;
        let key = DataKey::Escrow(id);
        env.storage().persistent().set(&key, &esc);
        env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.storage().instance().set(&DataKey::EscrowReserved, &(Self::escrow_reserved(env.clone()) - esc.amount));
        let token_id = Self::token(env.clone());
        token::Client::new(&env, &token_id).transfer(&env.current_contract_address(), &esc.merchant, &esc.amount);
        Pay { agent: esc.agent.clone(), merchant: esc.merchant.clone(), amount: esc.amount }.publish(&env);
        EscrowReleased { agent: esc.agent, merchant: esc.merchant, id, amount: esc.amount }.publish(&env);
        Ok(())
    }
    /// Owner refunds anytime; anyone after expiry. Funds stay in vault.
    pub fn escrow_refund(env: Env, id: u64) -> Result<(), Error> {
        let mut esc = Self::get_escrow(env.clone(), id).ok_or(Error::EscrowNotFound)?;
        if esc.status != EscrowStatus::Held { return Err(Error::EscrowNotHeld); }
        if env.ledger().timestamp() < esc.expiry { Self::require_owner_auth(&env); }
        esc.status = EscrowStatus::Refunded;
        let key = DataKey::Escrow(id);
        env.storage().persistent().set(&key, &esc);
        env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.storage().instance().set(&DataKey::EscrowReserved, &(Self::escrow_reserved(env.clone()) - esc.amount));
        EscrowRefunded { agent: esc.agent, id, amount: esc.amount }.publish(&env);
        Ok(())
    }
    /// Owner creates a one-time budget link: fixed amount to a merchant,
    /// redeemable once by whoever holds the secret code (hash stored).
    pub fn create_budget_link(env: Env, agent: Address, merchant: Address, amount: i128, expiry: u64, code_hash: BytesN<32>) -> Result<u64, Error> {
        Self::require_owner_auth(&env);
        if amount <= 0 || expiry <= env.ledger().timestamp() { return Err(Error::InvalidConfig); }
        let id: u64 = env.storage().instance().get(&DataKey::NextLinkId).unwrap_or(1);
        let link = BudgetLink { id, agent: agent.clone(), merchant: merchant.clone(), amount, expiry, code_hash, redeemed: false };
        let key = DataKey::BudgetLink(id);
        env.storage().persistent().set(&key, &link);
        env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.storage().instance().set(&DataKey::NextLinkId, &(id + 1));
        let mut ids: Vec<u64> = env.storage().instance().get(&DataKey::LinkIds).unwrap_or_else(|| Vec::new(&env));
        ids.push_back(id); env.storage().instance().set(&DataKey::LinkIds, &ids);
        BudgetLinkCreated { agent, merchant, id, amount, expiry }.publish(&env);
        Ok(id)
    }
    pub fn get_budget_link(env: Env, id: u64) -> Option<BudgetLink> { env.storage().persistent().get(&DataKey::BudgetLink(id)) }
    pub fn get_budget_links(env: Env) -> Vec<BudgetLink> {
        let mut out = Vec::new(&env);
        let ids: Vec<u64> = env.storage().instance().get(&DataKey::LinkIds).unwrap_or_else(|| Vec::new(&env));
        for id in ids.iter() { if let Some(l) = Self::get_budget_link(env.clone(), id) { out.push_back(l); } }
        out
    }
    pub fn redeem_budget_link(env: Env, id: u64, secret: Bytes) -> Result<(), Error> {
        let mut link = Self::get_budget_link(env.clone(), id).ok_or(Error::BudgetLinkNotFound)?;
        if link.redeemed { return Err(Error::BudgetLinkRedeemed); }
        let now = env.ledger().timestamp();
        if now >= link.expiry { return Err(Error::BudgetLinkExpired); }
        if env.crypto().sha256(&secret).to_bytes() != link.code_hash { return Err(Error::InvalidCode); }
        Self::check_frozen(&env, &link.agent, now)?;
        let mut policy = Self::load_policy(&env, &link.agent)?;
        Self::check_common(&policy, &link.merchant, link.amount, now)?;
        Self::check_office_hours(&policy, now)?;
        let category = Self::check_caps(&env, &link.agent, &policy, &link.merchant, link.amount, now)?;
        Self::check_usd_caps(&env, &link.agent, &policy, link.amount, now)?;
        if link.amount > Self::available_balance(env.clone()) { return Err(Error::InsufficientBalance); }
        link.redeemed = true;
        let key = DataKey::BudgetLink(id);
        env.storage().persistent().set(&key, &link);
        env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        Self::execute(&env, &link.agent.clone(), &link.merchant.clone(), link.amount, &mut policy, category, now);
        BudgetLinkRedeemed { agent: link.agent, merchant: link.merchant, id, amount: link.amount }.publish(&env);
        Ok(())
    }

    /// Owner withdraws vault funds (e.g. to close the allowance).
    pub fn withdraw(env: Env, to: Address, amount: i128) -> Result<(), Error> {
        Self::require_owner_auth(&env);
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if amount > Self::available_balance(env.clone()) {
            return Err(Error::InsufficientBalance);
        }
        Self::bump_instance(&env);
        let token_id = Self::token(env.clone());
        token::Client::new(&env, &token_id).transfer(
            &env.current_contract_address(),
            &to,
            &amount,
        );
        Withdraw { to, amount }.publish(&env);
        Ok(())
    }
}

impl LeashVault {
    fn bump_instance(env: &Env) {
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    #[allow(clippy::too_many_arguments)]
    fn set_policy_internal(
        env: &Env,
        agent: Address,
        per_tx_cap: i128,
        daily_cap: i128,
        expiry: u64,
        allowlist: Vec<Address>,
        approval_threshold: i128,
        hours_enabled: bool,
        start_hour: u32,
        end_hour: u32,
        category_caps: Vec<CategoryCap>,
        emit_extras: bool,
    ) -> Result<(), Error> {
        Self::require_owner_auth(&env);
        if per_tx_cap <= 0 || daily_cap <= 0 || per_tx_cap > daily_cap {
            return Err(Error::InvalidPolicy);
        }
        if expiry <= env.ledger().timestamp() {
            return Err(Error::InvalidPolicy);
        }
        if approval_threshold < 0 || approval_threshold >= per_tx_cap {
            // 0 = disabled. A threshold at/above the per-tx cap could
            // never trigger (pay() already refuses those amounts), so
            // it is a configuration error, not a silent no-op.
            return Err(Error::InvalidPolicy);
        }
        if start_hour > 23 || end_hour > 23 || (hours_enabled && start_hour == end_hour) {
            return Err(Error::InvalidPolicy);
        }
        if category_caps.len() > MAX_CATEGORY_CAPS {
            return Err(Error::InvalidPolicy);
        }
        for (i, cap) in category_caps.iter().enumerate() {
            if cap.daily_cap <= 0 || cap.daily_cap > daily_cap {
                return Err(Error::InvalidPolicy);
            }
            for other in category_caps.iter().skip(i as usize + 1) {
                if other.category == cap.category {
                    return Err(Error::InvalidPolicy);
                }
            }
        }
        Self::bump_instance(env);

        let key = DataKey::Policy(agent.clone());
        let old_policy: Option<Policy> = env.storage().persistent().get(&key);
        if old_policy.is_none() {
            let mut agents: Vec<Address> = env
                .storage()
                .instance()
                .get(&DataKey::Agents)
                .unwrap_or_else(|| Vec::new(env));
            if agents.len() >= MAX_AGENTS {
                return Err(Error::TooManyAgents);
            }
            agents.push_back(agent.clone());
            env.storage().instance().set(&DataKey::Agents, &agents);
        }

        // Replacing a policy resets daily + category counters: clear
        // counters for the union of old and new categories.
        let today = env.ledger().timestamp() / DAY_SECS;
        let mut reset: Vec<Symbol> = Vec::new(env);
        if let Some(old) = &old_policy {
            for cap in old.category_caps.iter() {
                if !reset.contains(&cap.category) {
                    reset.push_back(cap.category);
                }
            }
        }
        for cap in category_caps.iter() {
            if !reset.contains(&cap.category) {
                reset.push_back(cap.category);
            }
        }
        for category in reset.iter() {
            let spend_key = DataKey::CategorySpend(agent.clone(), category);
            env.storage().persistent().set(
                &spend_key,
                &CategorySpend {
                    spent_today: 0,
                    day_bucket: today,
                },
            );
            env.storage()
                .persistent()
                .extend_ttl(&spend_key, TTL_THRESHOLD, TTL_EXTEND_TO);
        }

        let category_cap_count = category_caps.len();
        let policy = Policy {
            per_tx_cap,
            daily_cap,
            spent_today: 0,
            day_bucket: today,
            expiry,
            revoked: false,
            allowlist,
            approval_threshold,
            hours_enabled,
            start_hour,
            end_hour,
            category_caps,
        };
        env.storage().persistent().set(&key, &policy);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        PolicySet {
            agent: agent.clone(),
            per_tx_cap,
            daily_cap,
            expiry,
        }
        .publish(env);
        if emit_extras {
            PolicyExtrasSet {
                agent,
                approval_threshold,
                hours_enabled,
                start_hour,
                end_hour,
                category_cap_count,
            }
            .publish(env);
        }
        Ok(())
    }

    fn load_policy(env: &Env, agent: &Address) -> Result<Policy, Error> {
        env.storage()
            .persistent()
            .get(&DataKey::Policy(agent.clone()))
            .ok_or(Error::NoPolicy)
    }

    /// Rules that apply identically to direct pay, request, and
    /// approval: revocation, policy expiry, per-tx cap, allowlist.
    fn check_common(
        policy: &Policy,
        merchant: &Address,
        amount: i128,
        now: u64,
    ) -> Result<(), Error> {
        if policy.revoked {
            return Err(Error::Revoked);
        }
        if now >= policy.expiry {
            return Err(Error::Expired);
        }
        if amount > policy.per_tx_cap {
            return Err(Error::PerTxCapExceeded);
        }
        if !policy.allowlist.contains(merchant) {
            return Err(Error::MerchantNotAllowed);
        }
        Ok(())
    }

    fn check_office_hours(policy: &Policy, now: u64) -> Result<(), Error> {
        if !policy.hours_enabled {
            return Ok(());
        }
        let hour = ((now % DAY_SECS) / 3_600) as u32;
        let inside = if policy.start_hour < policy.end_hour {
            hour >= policy.start_hour && hour < policy.end_hour
        } else {
            // Wraps midnight, e.g. 22–6. start == end is rejected at
            // set_policy time while enabled.
            hour >= policy.start_hour || hour < policy.end_hour
        };
        if inside {
            Ok(())
        } else {
            Err(Error::OutsideOfficeHours)
        }
    }

    /// Daily + category budget checks (no state change). Returns the
    /// merchant's category when it has a cap for this agent, so
    /// `execute` knows which counter to increment.
    fn check_caps(
        env: &Env,
        agent: &Address,
        policy: &Policy,
        merchant: &Address,
        amount: i128,
        now: u64,
    ) -> Result<Option<Symbol>, Error> {
        let today = now / DAY_SECS;
        let spent = if policy.day_bucket == today {
            policy.spent_today
        } else {
            0
        };
        if spent + amount > policy.daily_cap {
            return Err(Error::DailyCapExceeded);
        }
        if policy.category_caps.is_empty() {
            return Ok(None);
        }
        let category = Self::get_merchant_category(env.clone(), merchant.clone())
            .ok_or(Error::MerchantUncategorized)?;
        for cap in policy.category_caps.iter() {
            if cap.category == category {
                let cat_spent = Self::get_category_spend(env.clone(), agent.clone(), category.clone());
                if cat_spent + amount > cap.daily_cap {
                    return Err(Error::CategoryCapExceeded);
                }
                return Ok(Some(category));
            }
        }
        // Mapped category with no cap for this agent: uncapped by
        // owner choice (per-tx/daily caps above still apply).
        Ok(None)
    }

    /// Count the payment against daily + category budgets, move the
    /// tokens, emit the standard `pay` event. Callers must have run
    /// every check first; this is the only place funds move for agents.
    fn execute(
        env: &Env,
        agent: &Address,
        merchant: &Address,
        amount: i128,
        policy: &mut Policy,
        category: Option<Symbol>,
        now: u64,
    ) {
        Self::count_spend(env, agent, amount, policy, category, now);
        let token_id = Self::token(env.clone());
        token::Client::new(env, &token_id).transfer(
            &env.current_contract_address(),
            merchant,
            &amount,
        );
        Pay {
            agent: agent.clone(),
            merchant: merchant.clone(),
            amount,
        }
        .publish(env);
    }

    fn count_spend(
        env: &Env,
        agent: &Address,
        amount: i128,
        policy: &mut Policy,
        category: Option<Symbol>,
        now: u64,
    ) {
        Self::record_velocity(env, agent, now);
        let today = now / DAY_SECS;
        if policy.day_bucket != today {
            policy.day_bucket = today;
            policy.spent_today = 0;
        }
        policy.spent_today += amount;
        let key = DataKey::Policy(agent.clone());
        env.storage().persistent().set(&key, policy);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);

        if let Some(category) = category {
            let spent = Self::get_category_spend(env.clone(), agent.clone(), category.clone());
            let spend_key = DataKey::CategorySpend(agent.clone(), category);
            env.storage().persistent().set(
                &spend_key,
                &CategorySpend {
                    spent_today: spent + amount,
                    day_bucket: today,
                },
            );
            env.storage()
                .persistent()
                .extend_ttl(&spend_key, TTL_THRESHOLD, TTL_EXTEND_TO);
        }
        Self::bump_instance(env);
    }


    fn require_owner_auth(env: &Env) {
        Self::owner(env.clone()).require_auth();
        if let Some(ms) = env.storage().instance().get::<_, MultisigConfig>(&DataKey::Multisig) {
            for signer in ms.signers.iter() { signer.require_auth(); }
        }
        // Owner activity refreshes the dead-man heartbeat.
        if let Some(mut dm) = env.storage().instance().get::<_, DeadmanConfig>(&DataKey::Deadman) {
            if dm.backup.is_some() {
                dm.last_heartbeat = env.ledger().timestamp();
                env.storage().instance().set(&DataKey::Deadman, &dm);
            }
        }
        Self::bump_instance(env);
    }
    fn check_frozen(env: &Env, agent: &Address, now: u64) -> Result<(), Error> {
        if let Some(st) = env.storage().persistent().get::<_, FreezeState>(&DataKey::FreezeState(agent.clone())) {
            if st.frozen_until > now { return Err(Error::Frozen); }
        }
        Ok(())
    }
    /// Returns true when this payment trips the velocity rule: agent
    /// is frozen and caller must NOT move funds (call still succeeds
    /// so the freeze state persists on-chain).
    fn velocity_gate(env: &Env, agent: &Address, now: u64) -> bool {
        let cfg = match env.storage().persistent().get::<_, FreezeConfig>(&DataKey::FreezeConfig(agent.clone())) {
            Some(c) if c.max_count > 0 => c,
            _ => return false,
        };
        let key = DataKey::FreezeState(agent.clone());
        let mut st: FreezeState = env.storage().persistent().get(&key)
            .unwrap_or(FreezeState { window_start: now, window_count: 0, frozen_until: 0 });
        if now >= st.window_start + cfg.window_secs {
            st.window_start = now; st.window_count = 0;
        }
        if st.window_count >= cfg.max_count {
            st.frozen_until = now + cfg.freeze_secs;
            env.storage().persistent().set(&key, &st);
            env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
            AgentFrozen { agent: agent.clone(), frozen_until: st.frozen_until, window_count: st.window_count }.publish(env);
            return true;
        }
        false
    }
    fn record_velocity(env: &Env, agent: &Address, now: u64) {
        let cfg = match env.storage().persistent().get::<_, FreezeConfig>(&DataKey::FreezeConfig(agent.clone())) {
            Some(c) if c.max_count > 0 => c,
            _ => return,
        };
        let key = DataKey::FreezeState(agent.clone());
        let mut st: FreezeState = env.storage().persistent().get(&key)
            .unwrap_or(FreezeState { window_start: now, window_count: 0, frozen_until: 0 });
        if now >= st.window_start + cfg.window_secs { st.window_start = now; st.window_count = 0; }
        st.window_count += 1;
        env.storage().persistent().set(&key, &st);
        env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
    }
    /// USD-denominated caps via SEP-40 oracle. Disabled unless both
    /// oracle and per-agent caps are set. Daily USD spend is valued at
    /// the current price (documented approximation). Fail-closed on
    /// missing/stale price.
    fn check_usd_caps(env: &Env, agent: &Address, policy: &Policy, amount: i128, now: u64) -> Result<(), Error> {
        let caps = match env.storage().persistent().get::<_, UsdCaps>(&DataKey::UsdCaps(agent.clone())) {
            Some(c) if c.per_tx_usd > 0 || c.daily_usd > 0 => c,
            _ => return Ok(()),
        };
        let cfg = env.storage().instance().get::<_, OracleConfig>(&DataKey::OracleConfig)
            .ok_or(Error::OracleUnavailable)?;
        let oracle = cfg.oracle.ok_or(Error::OracleUnavailable)?;
        let price_data: Option<PriceData> = env.invoke_contract(
            &oracle, &Symbol::new(env, "lastprice"),
            soroban_sdk::vec![env, OracleAsset::Other(cfg.asset).into_val(env)],
        );
        let pd = price_data.ok_or(Error::OracleUnavailable)?;
        if pd.price <= 0 { return Err(Error::OracleUnavailable); }
        if now > pd.timestamp + 1_800 { return Err(Error::OracleStale); }
        let decimals: u32 = env.invoke_contract(&oracle, &Symbol::new(env, "decimals"), soroban_sdk::vec![env]);
        let scale = 10i128.checked_pow(decimals).ok_or(Error::OracleUnavailable)?;
        // token amount is 7-decimal; USD value scaled to 7 decimals.
        let usd = amount.checked_mul(pd.price).ok_or(Error::UsdCapExceeded)? / scale;
        if caps.per_tx_usd > 0 && usd > caps.per_tx_usd { return Err(Error::UsdCapExceeded); }
        if caps.daily_usd > 0 {
            let today = now / DAY_SECS;
            let spent = if policy.day_bucket == today { policy.spent_today } else { 0 };
            let spent_usd = spent.checked_mul(pd.price).ok_or(Error::UsdCapExceeded)? / scale;
            if spent_usd + usd > caps.daily_usd { return Err(Error::UsdCapExceeded); }
        }
        Ok(())
    }

    fn pending_ids(env: &Env) -> Vec<u64> {
        env.storage()
            .instance()
            .get(&DataKey::PendingIds)
            .unwrap_or_else(|| Vec::new(env))
    }

    fn load_pending(env: &Env, id: u64) -> Result<PendingPayment, Error> {
        let pending: PendingPayment = env
            .storage()
            .persistent()
            .get(&DataKey::Pending(id))
            .ok_or(Error::PendingNotFound)?;
        if pending.status != PendingStatus::Pending {
            return Err(Error::PendingNotPending);
        }
        Ok(pending)
    }

    fn store_pending(env: &Env, pending: &PendingPayment) {
        let key = DataKey::Pending(pending.id);
        env.storage().persistent().set(&key, pending);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    fn remove_pending_id(env: &Env, id: u64) {
        let mut ids = Self::pending_ids(env);
        if let Some(index) = ids.first_index_of(id) {
            ids.remove(index);
            env.storage().instance().set(&DataKey::PendingIds, &ids);
        }
    }
}

mod test;
