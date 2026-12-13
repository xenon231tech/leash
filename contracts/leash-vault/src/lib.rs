//! Leash — put your AI agent on a leash.
//!
//! A Soroban vault that holds an owner's USDC and lets a delegated AI
//! agent spend it only inside an on-chain policy: per-transaction cap,
//! daily cap, expiry, merchant allowlist, and instant revoke. The
//! policy is enforced by this contract on every payment, so a rogue or
//! prompt-injected agent cannot overspend even if it holds its own key.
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

/// Agent paid a merchant inside its policy. This is the event merchant
/// servers verify before serving a paid resource.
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
}

/// Spending policy for one agent. Stored per agent address.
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
    Policy(Address),
}

const DAY_SECS: u64 = 86_400;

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

    /// Token balance currently held by the vault.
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
        let token_id = Self::token(env.clone());
        token::Client::new(&env, &token_id).transfer(
            &from,
            &env.current_contract_address(),
            &amount,
        );
        Deposit { from, amount }.publish(&env);
        Ok(())
    }

    /// Owner creates or replaces an agent's policy. Replacing a policy
    /// resets the daily spend counter and clears the revoked flag, so
    /// this is also how a revoked agent is reinstated.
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
        let policy = Policy {
            per_tx_cap,
            daily_cap,
            spent_today: 0,
            day_bucket: env.ledger().timestamp() / DAY_SECS,
            expiry,
            revoked: false,
            allowlist,
        };
        env.storage()
            .instance()
            .set(&DataKey::Policy(agent.clone()), &policy);
        PolicySet {
            agent,
            per_tx_cap,
            daily_cap,
            expiry,
        }
        .publish(&env);
        Ok(())
    }

    /// Owner instantly revokes an agent. Takes effect on the next pay().
    pub fn revoke(env: Env, agent: Address) -> Result<(), Error> {
        Self::owner(env.clone()).require_auth();
        let key = DataKey::Policy(agent.clone());
        let mut policy: Policy = env
            .storage()
            .instance()
            .get(&key)
            .ok_or(Error::NoPolicy)?;
        policy.revoked = true;
        env.storage().instance().set(&key, &policy);
        Revoke { agent }.publish(&env);
        Ok(())
    }

    pub fn get_policy(env: Env, agent: Address) -> Option<Policy> {
        env.storage().instance().get(&DataKey::Policy(agent))
    }

    /// The agent pays a merchant. Every policy rule is checked here,
    /// on-chain, before any token moves. This is the leash.
    pub fn pay(env: Env, agent: Address, merchant: Address, amount: i128) -> Result<(), Error> {
        agent.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let key = DataKey::Policy(agent.clone());
        let mut policy: Policy = env
            .storage()
            .instance()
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

        // Roll the daily window if the UTC day changed.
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
        env.storage().instance().set(&key, &policy);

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

mod test;
