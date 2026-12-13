//! Leash — put your AI agents on a leash.
//!
//! A Soroban vault that holds an owner's USDC and lets many delegated
//! AI agents spend it, each inside its own on-chain policy:
//! per-transaction cap, daily cap, expiry, merchant allowlist, and
//! instant revoke. Policies, daily spend counters, and revocation are
//! tracked per agent address, so agents sharing one vault cannot
//! affect each other's allowance. Every rule is enforced by this
//! contract on every payment, so a rogue or prompt-injected agent
//! cannot overspend even if it holds its own key.
//!
//! Amounts are in the token's smallest unit (USDC: 7 decimals, so
//! 1 USDC = 10_000_000).

#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Env, Vec,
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
#[contractevent(topics = ["policy"], data_format = "vec")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicySet {
    #[topic]
    pub agent: Address,
    pub per_tx_cap: i128,
    pub daily_cap: i128,
    pub expiry: u64,
}

/// Owner revoked an agent. Wire format: topics ("revoke", agent).
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Revoke {
    #[topic]
    pub agent: Address,
}

/// An agent paid a merchant inside its own policy. This is the event
/// merchant servers verify before serving a paid resource; the agent
/// topic identifies which of the vault's agents paid.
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
}

/// Spending policy for one agent. Stored per agent address in
/// persistent storage, so each agent's caps, daily counter, expiry,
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
}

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
}

const DAY_SECS: u64 = 86_400;
/// Registry bound: keeps the instance-storage agent list (and
/// `get_all_policies`) a sane size. Replacing an existing agent's
/// policy never counts against it.
const MAX_AGENTS: u32 = 64;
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

    /// Owner creates or replaces one agent's policy. Other agents'
    /// policies and counters are untouched. Replacing a policy resets
    /// that agent's daily spend counter and clears its revoked flag,
    /// so this is also how a revoked agent is reinstated. First-time
    /// agents join the registry (bounded by MAX_AGENTS).
    pub fn set_policy(
        env: Env,
        agent: Address,
        per_tx_cap: i128,
        daily_cap: i128,
        expiry: u64,
        allowlist: Vec<Address>,
    ) -> Result<(), Error> {
        Self::owner(env.clone()).require_auth();
        if per_tx_cap <= 0 || daily_cap <= 0 || per_tx_cap > daily_cap {
            return Err(Error::InvalidPolicy);
        }
        if expiry <= env.ledger().timestamp() {
            return Err(Error::InvalidPolicy);
        }
        Self::bump_instance(&env);

        let key = DataKey::Policy(agent.clone());
        if !env.storage().persistent().has(&key) {
            let mut agents: Vec<Address> = env
                .storage()
                .instance()
                .get(&DataKey::Agents)
                .unwrap_or_else(|| Vec::new(&env));
            if agents.len() >= MAX_AGENTS {
                return Err(Error::TooManyAgents);
            }
            agents.push_back(agent.clone());
            env.storage().instance().set(&DataKey::Agents, &agents);
        }

        let policy = Policy {
            per_tx_cap,
            daily_cap,
            spent_today: 0,
            day_bucket: env.ledger().timestamp() / DAY_SECS,
            expiry,
            revoked: false,
            allowlist,
        };
        env.storage().persistent().set(&key, &policy);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        PolicySet {
            agent,
            per_tx_cap,
            daily_cap,
            expiry,
        }
        .publish(&env);
        Ok(())
    }

    /// Owner instantly revokes one agent. Takes effect on that agent's
    /// next pay(); every other agent keeps paying normally.
    pub fn revoke(env: Env, agent: Address) -> Result<(), Error> {
        Self::owner(env.clone()).require_auth();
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

    /// An agent pays a merchant. Every rule of *that agent's* policy
    /// is checked here, on-chain, before any token moves. This is
    /// the leash.
    pub fn pay(env: Env, agent: Address, merchant: Address, amount: i128) -> Result<(), Error> {
        agent.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let key = DataKey::Policy(agent.clone());
        let mut policy: Policy = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::NoPolicy)?;

        if policy.revoked {
            return Err(Error::Revoked);
        }
        let now = env.ledger().timestamp();
        if now >= policy.expiry {
            return Err(Error::Expired);
        }
        if amount > policy.per_tx_cap {
            return Err(Error::PerTxCapExceeded);
        }
        if !policy.allowlist.contains(&merchant) {
            return Err(Error::MerchantNotAllowed);
        }

        // Roll this agent's daily window if the UTC day changed.
        let today = now / DAY_SECS;
        if policy.day_bucket != today {
            policy.day_bucket = today;
            policy.spent_today = 0;
        }
        if policy.spent_today + amount > policy.daily_cap {
            return Err(Error::DailyCapExceeded);
        }
        if amount > Self::balance(env.clone()) {
            return Err(Error::InsufficientBalance);
        }

        policy.spent_today += amount;
        env.storage().persistent().set(&key, &policy);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        Self::bump_instance(&env);

        let token_id = Self::token(env.clone());
        token::Client::new(&env, &token_id).transfer(
            &env.current_contract_address(),
            &merchant,
            &amount,
        );
        Pay {
            agent,
            merchant,
            amount,
        }
        .publish(&env);
        Ok(())
    }

    /// Owner withdraws vault funds (e.g. to close the allowance).
    pub fn withdraw(env: Env, to: Address, amount: i128) -> Result<(), Error> {
        Self::owner(env.clone()).require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if amount > Self::balance(env.clone()) {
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
}

mod test;
