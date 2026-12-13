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
    agent_b: Address,
    merchant: Address,
    stranger: Address,
}

fn setup() -> Setup {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|li| li.timestamp = NOW);

    let owner = Address::generate(&env);
    let agent = Address::generate(&env);
    let agent_b = Address::generate(&env);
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
        agent_b,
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

// ---- Multi-agent (v2): one vault, many agents, isolated policies ----

fn set_policy_for(
    s: &Setup,
    agent: &Address,
    per_tx_cap: i128,
    daily_cap: i128,
    expiry: u64,
    allowlist: &[Address],
) {
    let mut list = Vec::new(&s.env);
    for a in allowlist {
        list.push_back(a.clone());
    }
    s.vault
        .set_policy(agent, &per_tx_cap, &daily_cap, &expiry, &list);
}

/// Fund vault with 50 USDC; agent A: 1/tx, 2/day. Agent B: 0.5/tx, 0.5/day.
fn funded_with_two_agents(s: &Setup) {
    s.vault.deposit(&s.owner, &(50 * USDC));
    set_policy_for(s, &s.agent, USDC, 2 * USDC, NOW + 3 * DAY_SECS, &[s.merchant.clone()]);
    set_policy_for(
        s,
        &s.agent_b,
        USDC / 2,
        USDC / 2,
        NOW + 3 * DAY_SECS,
        &[s.merchant.clone()],
    );
}

#[test]
fn two_agents_caps_are_independent() {
    let s = setup();
    funded_with_two_agents(&s);

    // 1 USDC is inside A's per-tx cap but over B's.
    let res = s.vault.try_pay(&s.agent_b, &s.merchant, &USDC);
    assert_eq!(res, Err(Ok(Error::PerTxCapExceeded)));
    s.vault.pay(&s.agent, &s.merchant, &USDC);

    // B exhausts its own 0.5 daily cap; A is unaffected.
    s.vault.pay(&s.agent_b, &s.merchant, &(USDC / 2));
    let res = s.vault.try_pay(&s.agent_b, &s.merchant, &1);
    assert_eq!(res, Err(Ok(Error::DailyCapExceeded)));
    s.vault.pay(&s.agent, &s.merchant, &USDC);

    assert_eq!(s.vault.get_policy(&s.agent).unwrap().spent_today, 2 * USDC);
    assert_eq!(s.vault.get_policy(&s.agent_b).unwrap().spent_today, USDC / 2);
    assert_eq!(s.token.balance(&s.merchant), 2 * USDC + USDC / 2);
}

#[test]
fn revoke_one_agent_other_still_pays() {
    let s = setup();
    funded_with_two_agents(&s);
    s.vault.pay(&s.agent, &s.merchant, &(USDC / 2));
    s.vault.pay(&s.agent_b, &s.merchant, &(USDC / 2));

    s.vault.revoke(&s.agent);
    let res = s.vault.try_pay(&s.agent, &s.merchant, &(USDC / 2));
    assert_eq!(res, Err(Ok(Error::Revoked)));

    // B's policy is untouched: not revoked, counter preserved.
    // (B's daily cap is 0.5 and already spent, so re-policy B with a
    // bigger daily cap to prove payment still works post-revoke-of-A.)
    assert!(!s.vault.get_policy(&s.agent_b).unwrap().revoked);
    set_policy_for(&s, &s.agent_b, USDC / 2, 2 * USDC, NOW + 3 * DAY_SECS, &[s.merchant.clone()]);
    s.vault.pay(&s.agent_b, &s.merchant, &(USDC / 2));
    assert_eq!(s.token.balance(&s.merchant), USDC + USDC / 2);

    // Reinstating A does not disturb B either.
    set_policy_for(&s, &s.agent, USDC, 2 * USDC, NOW + 3 * DAY_SECS, &[s.merchant.clone()]);
    s.vault.pay(&s.agent, &s.merchant, &(USDC / 2));
    assert_eq!(s.vault.get_policy(&s.agent_b).unwrap().spent_today, USDC / 2);
}

#[test]
fn unknown_agent_rejected() {
    let s = setup();
    funded_with_two_agents(&s);
    // Stranger was never given a policy on this vault.
    let res = s.vault.try_pay(&s.stranger, &s.merchant, &(USDC / 2));
    assert_eq!(res, Err(Ok(Error::NoPolicy)));
    let res = s.vault.try_revoke(&s.stranger);
    assert_eq!(res, Err(Ok(Error::NoPolicy)));
    assert_eq!(s.vault.get_policy(&s.stranger), None);
    assert!(!s.vault.get_agents().contains(&s.stranger));
}

#[test]
fn per_agent_daily_rollover() {
    let s = setup();
    s.vault.deposit(&s.owner, &(50 * USDC));
    set_policy_for(&s, &s.agent, USDC, 2 * USDC, NOW + 3 * DAY_SECS, &[s.merchant.clone()]);
    set_policy_for(&s, &s.agent_b, USDC, USDC, NOW + 3 * DAY_SECS, &[s.merchant.clone()]);

    // Day 0: both exhaust their own daily caps.
    s.vault.pay(&s.agent, &s.merchant, &USDC);
    s.vault.pay(&s.agent, &s.merchant, &USDC);
    s.vault.pay(&s.agent_b, &s.merchant, &USDC);
    assert_eq!(
        s.vault.try_pay(&s.agent, &s.merchant, &1),
        Err(Ok(Error::DailyCapExceeded))
    );
    assert_eq!(
        s.vault.try_pay(&s.agent_b, &s.merchant, &1),
        Err(Ok(Error::DailyCapExceeded))
    );

    // Next UTC day: A's counter rolls on A's next payment...
    s.env
        .ledger()
        .with_mut(|li| li.timestamp = NOW + DAY_SECS);
    s.vault.pay(&s.agent, &s.merchant, &USDC);
    assert_eq!(s.vault.get_policy(&s.agent).unwrap().spent_today, USDC);
    // ...while B's stored counter still shows yesterday until B pays,
    // then it resets to just today's payment (not 2 USDC).
    assert_eq!(s.vault.get_policy(&s.agent_b).unwrap().spent_today, USDC);
    s.vault.pay(&s.agent_b, &s.merchant, &USDC);
    let b = s.vault.get_policy(&s.agent_b).unwrap();
    assert_eq!(b.spent_today, USDC);
    assert_eq!(b.day_bucket, (NOW + DAY_SECS) / DAY_SECS);
}

#[test]
fn agents_registry_lists_each_agent_once() {
    let s = setup();
    funded_with_two_agents(&s);
    // Replacing A's policy must not duplicate A in the registry.
    set_policy_for(&s, &s.agent, 3 * USDC, 4 * USDC, NOW + 3 * DAY_SECS, &[s.merchant.clone()]);

    assert_eq!(
        s.vault.get_agents(),
        Vec::from_array(&s.env, [s.agent.clone(), s.agent_b.clone()])
    );
    let all = s.vault.get_all_policies();
    assert_eq!(all.len(), 2);
    assert_eq!(all.get(0).unwrap().0, s.agent);
    assert_eq!(all.get(0).unwrap().1.per_tx_cap, 3 * USDC);
    assert_eq!(all.get(1).unwrap().0, s.agent_b);
    assert_eq!(all.get(1).unwrap().1.per_tx_cap, USDC / 2);
}

#[test]
fn allowlist_is_per_agent() {
    let s = setup();
    s.vault.deposit(&s.owner, &(50 * USDC));
    // A may pay the merchant; B may only pay the stranger.
    set_policy_for(&s, &s.agent, USDC, 2 * USDC, NOW + 3 * DAY_SECS, &[s.merchant.clone()]);
    set_policy_for(&s, &s.agent_b, USDC, 2 * USDC, NOW + 3 * DAY_SECS, &[s.stranger.clone()]);

    assert_eq!(
        s.vault.try_pay(&s.agent_b, &s.merchant, &(USDC / 2)),
        Err(Ok(Error::MerchantNotAllowed))
    );
    assert_eq!(
        s.vault.try_pay(&s.agent, &s.stranger, &(USDC / 2)),
        Err(Ok(Error::MerchantNotAllowed))
    );
    s.vault.pay(&s.agent, &s.merchant, &(USDC / 2));
    s.vault.pay(&s.agent_b, &s.stranger, &(USDC / 2));
    assert_eq!(s.token.balance(&s.merchant), USDC / 2);
    assert_eq!(s.token.balance(&s.stranger), USDC / 2);
}
