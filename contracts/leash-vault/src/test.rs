#![cfg(test)]

use super::*;
use soroban_sdk::testutils::{Address as _, Events, Ledger};
use soroban_sdk::{vec, IntoVal, Symbol};
use soroban_sdk::token::{StellarAssetClient, TokenClient};

const USDC: i128 = 10_000_000; // 1 USDC at 7 decimals
const NOW: u64 = 1_797_000_000; // fixed test timestamp

struct Setup {
    env: Env,
    vault: LeashVaultClient<'static>,
    token: TokenClient<'static>,
    owner: Address,
    agent: Address,
    merchant: Address,
    stranger: Address,
}

fn setup() -> Setup {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| li.timestamp = NOW);

    let owner = Address::generate(&env);
    let agent = Address::generate(&env);
    let merchant = Address::generate(&env);
    let stranger = Address::generate(&env);

    // Test SEP-41 token (stands in for USDC), owner holds 100.
    let token_admin = Address::generate(&env);
    let token_id = env
        .register_stellar_asset_contract_v2(token_admin)
        .address();
    let token = TokenClient::new(&env, &token_id);
    StellarAssetClient::new(&env, &token_id).mint(&owner, &(100 * USDC));

    let vault_id = env.register(LeashVault, (owner.clone(), token_id.clone()));
    let vault = LeashVaultClient::new(&env, &vault_id);

    Setup {
        env,
        vault,
        token,
        owner,
        agent,
        merchant,
        stranger,
    }
}

/// Fund vault with 50 USDC; policy: 1 USDC/tx, 2 USDC/day, +1 day expiry.
fn funded_with_policy(s: &Setup) {
    s.vault.deposit(&s.owner, &(50 * USDC));
    let allowlist = Vec::from_array(&s.env, [s.merchant.clone()]);
    s.vault.set_policy(
        &s.agent,
        &USDC,
        &(2 * USDC),
        &(NOW + DAY_SECS),
        &allowlist,
    );
}

#[test]
fn deposit_and_balance() {
    let s = setup();
    s.vault.deposit(&s.owner, &(50 * USDC));
    assert_eq!(s.vault.balance(), 50 * USDC);
    assert_eq!(s.token.balance(&s.owner), 50 * USDC);
}

#[test]
fn pay_within_cap() {
    let s = setup();
    funded_with_policy(&s);
    s.vault.pay(&s.agent, &s.merchant, &(USDC / 2));
    assert_eq!(s.token.balance(&s.merchant), USDC / 2);
    assert_eq!(s.vault.balance(), 50 * USDC - USDC / 2);
    let policy = s.vault.get_policy(&s.agent).unwrap();
    assert_eq!(policy.spent_today, USDC / 2);
}

#[test]
fn pay_over_per_tx_cap_rejected() {
    let s = setup();
    funded_with_policy(&s);
    let res = s.vault.try_pay(&s.agent, &s.merchant, &(USDC + 1));
    assert_eq!(res, Err(Ok(Error::PerTxCapExceeded)));
    assert_eq!(s.token.balance(&s.merchant), 0);
}

#[test]
fn daily_cap_rejected() {
    let s = setup();
    funded_with_policy(&s);
    s.vault.pay(&s.agent, &s.merchant, &USDC);
    s.vault.pay(&s.agent, &s.merchant, &USDC);
    // Third payment is within per-tx cap but breaks the 2 USDC daily cap.
    let res = s.vault.try_pay(&s.agent, &s.merchant, &1);
    assert_eq!(res, Err(Ok(Error::DailyCapExceeded)));
}

#[test]
fn daily_window_rolls_over() {
    let s = setup();
    funded_with_policy(&s);
    s.vault.pay(&s.agent, &s.merchant, &USDC);
    s.vault.pay(&s.agent, &s.merchant, &USDC);
    // Next UTC day (still before expiry at NOW + 1 day only if NOW is
    // early in its day bucket; extend policy to be safe).
    let allowlist = Vec::from_array(&s.env, [s.merchant.clone()]);
    s.vault.set_policy(
        &s.agent,
        &USDC,
        &(2 * USDC),
        &(NOW + 3 * DAY_SECS),
        &allowlist,
    );
    s.vault.pay(&s.agent, &s.merchant, &USDC);
    s.vault.pay(&s.agent, &s.merchant, &USDC);
    s.env
        .ledger()
        .with_mut(|li| li.timestamp = NOW + DAY_SECS);
    // New day: counter reset, payment succeeds again.
    s.vault.pay(&s.agent, &s.merchant, &USDC);
    let policy = s.vault.get_policy(&s.agent).unwrap();
    assert_eq!(policy.spent_today, USDC);
}

#[test]
fn non_allowlisted_merchant_rejected() {
    let s = setup();
    funded_with_policy(&s);
    let res = s.vault.try_pay(&s.agent, &s.stranger, &(USDC / 2));
    assert_eq!(res, Err(Ok(Error::MerchantNotAllowed)));
}

#[test]
fn expired_policy_rejected() {
    let s = setup();
    funded_with_policy(&s);
    s.env
        .ledger()
        .with_mut(|li| li.timestamp = NOW + DAY_SECS);
    let res = s.vault.try_pay(&s.agent, &s.merchant, &(USDC / 2));
    assert_eq!(res, Err(Ok(Error::Expired)));
}

#[test]
fn revoked_agent_rejected() {
    let s = setup();
    funded_with_policy(&s);
    s.vault.revoke(&s.agent);
    let res = s.vault.try_pay(&s.agent, &s.merchant, &(USDC / 2));
    assert_eq!(res, Err(Ok(Error::Revoked)));
}

#[test]
fn agent_without_policy_rejected() {
    let s = setup();
    s.vault.deposit(&s.owner, &(50 * USDC));
    let res = s.vault.try_pay(&s.agent, &s.merchant, &(USDC / 2));
    assert_eq!(res, Err(Ok(Error::NoPolicy)));
}

#[test]
fn owner_withdraw() {
    let s = setup();
    funded_with_policy(&s);
    s.vault.withdraw(&s.owner, &(50 * USDC));
    assert_eq!(s.vault.balance(), 0);
    assert_eq!(s.token.balance(&s.owner), 100 * USDC);
}

#[test]
fn invalid_policy_rejected() {
    let s = setup();
    let allowlist = Vec::from_array(&s.env, [s.merchant.clone()]);
    // per-tx cap above daily cap
    let res = s
        .vault
        .try_set_policy(&s.agent, &(3 * USDC), &(2 * USDC), &(NOW + DAY_SECS), &allowlist);
    assert_eq!(res, Err(Ok(Error::InvalidPolicy)));
    // expiry in the past
    let res = s
        .vault
        .try_set_policy(&s.agent, &USDC, &(2 * USDC), &(NOW - 1), &allowlist);
    assert_eq!(res, Err(Ok(Error::InvalidPolicy)));
}

/// Merchant servers verify payments by this exact event shape, so pin
/// it: topics ("pay", agent, merchant), data = amount (single value).
/// (The test host only retains the last invocation's events.)
#[test]
fn pay_event_wire_format() {
    let s = setup();
    funded_with_policy(&s);
    s.vault.pay(&s.agent, &s.merchant, &(USDC / 2));

    assert_eq!(
        s.env.events().all().filter_by_contract(&s.vault.address),
        vec![
            &s.env,
            (
                s.vault.address.clone(),
                (
                    Symbol::new(&s.env, "pay"),
                    s.agent.clone(),
                    s.merchant.clone()
                )
                    .into_val(&s.env),
                (USDC / 2).into_val(&s.env),
            ),
        ]
    );
}
