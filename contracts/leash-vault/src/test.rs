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

// ---- v3: approval threshold, office hours, category budgets ----

fn sym(s: &Setup, name: &str) -> Symbol {
    Symbol::new(&s.env, name)
}

fn caps(s: &Setup, list: &[(&str, i128)]) -> Vec<CategoryCap> {
    let mut out = Vec::new(&s.env);
    for (name, cap) in list {
        out.push_back(CategoryCap {
            category: sym(s, name),
            daily_cap: *cap,
        });
    }
    out
}

#[allow(clippy::too_many_arguments)]
fn set_policy_v3_for(
    s: &Setup,
    agent: &Address,
    per_tx_cap: i128,
    daily_cap: i128,
    expiry: u64,
    allowlist: &[Address],
    approval_threshold: i128,
    hours: Option<(u32, u32)>,
    category_caps: Vec<CategoryCap>,
) {
    let mut list = Vec::new(&s.env);
    for a in allowlist {
        list.push_back(a.clone());
    }
    let (enabled, start, end) = match hours {
        Some((start, end)) => (true, start, end),
        None => (false, 0, 0),
    };
    s.vault.set_policy_v3(
        agent,
        &per_tx_cap,
        &daily_cap,
        &expiry,
        &list,
        &approval_threshold,
        &enabled,
        &start,
        &end,
        &category_caps,
    );
}

/// Fund 50; agent A: 5/tx, 10/day, threshold 1, no hours, no categories.
fn funded_with_threshold(s: &Setup) {
    s.vault.deposit(&s.owner, &(50 * USDC));
    set_policy_v3_for(
        s,
        &s.agent,
        5 * USDC,
        10 * USDC,
        NOW + 3 * DAY_SECS,
        &[s.merchant.clone()],
        USDC,
        None,
        Vec::new(&s.env),
    );
}

#[test]
fn pay_at_threshold_ok_above_requires_approval() {
    let s = setup();
    funded_with_threshold(&s);
    // Exactly at the threshold: direct pay, no approval needed.
    s.vault.pay(&s.agent, &s.merchant, &USDC);
    // One stroop above: refused, nothing moves, nothing counted.
    let res = s.vault.try_pay(&s.agent, &s.merchant, &(USDC + 1));
    assert_eq!(res, Err(Ok(Error::ApprovalRequired)));
    assert_eq!(s.token.balance(&s.merchant), USDC);
    assert_eq!(s.vault.get_policy(&s.agent).unwrap().spent_today, USDC);
}

#[test]
fn request_then_owner_approve_pays() {
    let s = setup();
    funded_with_threshold(&s);
    let id = s
        .vault
        .request_payment(&s.agent, &s.merchant, &(2 * USDC), &3_600);
    assert_eq!(id, 1);
    // No funds moved yet; request is listed as pending.
    assert_eq!(s.token.balance(&s.merchant), 0);
    let pending = s.vault.get_pending(&id).unwrap();
    assert_eq!(pending.status, PendingStatus::Pending);
    assert_eq!(pending.amount, 2 * USDC);
    assert_eq!(pending.expires_at, NOW + 3_600);
    assert_eq!(s.vault.get_pending_payments().len(), 1);

    s.vault.approve_payment(&id);
    assert_eq!(s.token.balance(&s.merchant), 2 * USDC);
    assert_eq!(s.vault.get_policy(&s.agent).unwrap().spent_today, 2 * USDC);
    assert_eq!(
        s.vault.get_pending(&id).unwrap().status,
        PendingStatus::Approved
    );
    assert_eq!(s.vault.get_pending_payments().len(), 0);
    // Double approval is refused.
    assert_eq!(
        s.vault.try_approve_payment(&id),
        Err(Ok(Error::PendingNotPending))
    );
}

#[test]
fn request_at_or_below_threshold_rejected() {
    let s = setup();
    funded_with_threshold(&s);
    assert_eq!(
        s.vault.try_request_payment(&s.agent, &s.merchant, &USDC, &3_600),
        Err(Ok(Error::ApprovalNotRequired))
    );
    // Threshold disabled (v2 policy): request path is closed entirely.
    set_policy_for(&s, &s.agent_b, 5 * USDC, 10 * USDC, NOW + 3 * DAY_SECS, &[s.merchant.clone()]);
    assert_eq!(
        s.vault
            .try_request_payment(&s.agent_b, &s.merchant, &(2 * USDC), &3_600),
        Err(Ok(Error::ApprovalNotRequired))
    );
    s.vault.pay(&s.agent_b, &s.merchant, &(2 * USDC));
}

#[test]
fn owner_reject_moves_nothing() {
    let s = setup();
    funded_with_threshold(&s);
    let id = s
        .vault
        .request_payment(&s.agent, &s.merchant, &(2 * USDC), &3_600);
    s.vault.reject_payment(&id);
    assert_eq!(s.token.balance(&s.merchant), 0);
    assert_eq!(s.vault.get_policy(&s.agent).unwrap().spent_today, 0);
    assert_eq!(
        s.vault.get_pending(&id).unwrap().status,
        PendingStatus::Rejected
    );
    assert_eq!(s.vault.get_pending_payments().len(), 0);
    assert_eq!(
        s.vault.try_approve_payment(&id),
        Err(Ok(Error::PendingNotPending))
    );
    assert_eq!(
        s.vault.try_reject_payment(&id),
        Err(Ok(Error::PendingNotPending))
    );
}

#[test]
fn pending_expires_and_cannot_be_approved() {
    let s = setup();
    funded_with_threshold(&s);
    let id = s
        .vault
        .request_payment(&s.agent, &s.merchant, &(2 * USDC), &60);
    // Too early to expire.
    assert_eq!(
        s.vault.try_expire_payment(&id),
        Err(Ok(Error::PendingNotExpired))
    );
    s.env.ledger().with_mut(|li| li.timestamp = NOW + 60);
    // At expires_at approval is already impossible.
    assert_eq!(
        s.vault.try_approve_payment(&id),
        Err(Ok(Error::PendingExpired))
    );
    s.vault.expire_payment(&id);
    assert_eq!(
        s.vault.get_pending(&id).unwrap().status,
        PendingStatus::Expired
    );
    assert_eq!(s.token.balance(&s.merchant), 0);
    assert_eq!(s.vault.get_pending_payments().len(), 0);
}

#[test]
fn agent_can_cancel_own_request_only() {
    let s = setup();
    funded_with_threshold(&s);
    let id = s
        .vault
        .request_payment(&s.agent, &s.merchant, &(2 * USDC), &3_600);
    assert_eq!(
        s.vault.try_cancel_payment(&s.agent_b, &id),
        Err(Ok(Error::InvalidRequest))
    );
    s.vault.cancel_payment(&s.agent, &id);
    assert_eq!(
        s.vault.get_pending(&id).unwrap().status,
        PendingStatus::Cancelled
    );
    assert_eq!(s.token.balance(&s.merchant), 0);
}

#[test]
fn unknown_pending_id_rejected() {
    let s = setup();
    funded_with_threshold(&s);
    assert_eq!(s.vault.get_pending(&99), None);
    assert_eq!(
        s.vault.try_approve_payment(&99),
        Err(Ok(Error::PendingNotFound))
    );
    assert_eq!(
        s.vault.try_reject_payment(&99),
        Err(Ok(Error::PendingNotFound))
    );
    assert_eq!(
        s.vault.try_expire_payment(&99),
        Err(Ok(Error::PendingNotFound))
    );
}

#[test]
fn request_ttl_bounds_enforced() {
    let s = setup();
    funded_with_threshold(&s);
    assert_eq!(
        s.vault.try_request_payment(&s.agent, &s.merchant, &(2 * USDC), &59),
        Err(Ok(Error::InvalidRequest))
    );
    assert_eq!(
        s.vault
            .try_request_payment(&s.agent, &s.merchant, &(2 * USDC), &(7 * DAY_SECS + 1)),
        Err(Ok(Error::InvalidRequest))
    );
    s.vault
        .request_payment(&s.agent, &s.merchant, &(2 * USDC), &(7 * DAY_SECS));
}

#[test]
fn request_validates_policy_like_pay() {
    let s = setup();
    funded_with_threshold(&s);
    // Over per-tx cap and non-allowlisted merchant fail at request time.
    assert_eq!(
        s.vault
            .try_request_payment(&s.agent, &s.merchant, &(5 * USDC + 1), &3_600),
        Err(Ok(Error::PerTxCapExceeded))
    );
    assert_eq!(
        s.vault
            .try_request_payment(&s.agent, &s.stranger, &(2 * USDC), &3_600),
        Err(Ok(Error::MerchantNotAllowed))
    );
    // Revoked agent cannot even file a request.
    s.vault.revoke(&s.agent);
    assert_eq!(
        s.vault.try_request_payment(&s.agent, &s.merchant, &(2 * USDC), &3_600),
        Err(Ok(Error::Revoked))
    );
}

#[test]
fn approve_rechecks_caps_at_execution() {
    let s = setup();
    s.vault.deposit(&s.owner, &(50 * USDC));
    // Daily cap 5, threshold 1: a 4-USDC request fits when filed...
    set_policy_v3_for(
        &s,
        &s.agent,
        5 * USDC,
        5 * USDC,
        NOW + 3 * DAY_SECS,
        &[s.merchant.clone()],
        USDC,
        None,
        Vec::new(&s.env),
    );
    let id = s
        .vault
        .request_payment(&s.agent, &s.merchant, &(4 * USDC), &3_600);
    // ...but the agent then spends 2 directly, so approval would break
    // the daily cap. No reservation was made; approval fails and the
    // request stays pending for the owner to reject.
    s.vault.pay(&s.agent, &s.merchant, &USDC);
    s.vault.pay(&s.agent, &s.merchant, &USDC);
    assert_eq!(
        s.vault.try_approve_payment(&id),
        Err(Ok(Error::DailyCapExceeded))
    );
    assert_eq!(
        s.vault.get_pending(&id).unwrap().status,
        PendingStatus::Pending
    );
    s.vault.reject_payment(&id);
    assert_eq!(s.token.balance(&s.merchant), 2 * USDC);
}

#[test]
fn approve_after_revoke_fails_until_reinstated() {
    let s = setup();
    funded_with_threshold(&s);
    let id = s
        .vault
        .request_payment(&s.agent, &s.merchant, &(2 * USDC), &3_600);
    s.vault.revoke(&s.agent);
    assert_eq!(
        s.vault.try_approve_payment(&id),
        Err(Ok(Error::Revoked))
    );
    // Reinstate (same v3 policy): the same pending request now approves.
    set_policy_v3_for(
        &s,
        &s.agent,
        5 * USDC,
        10 * USDC,
        NOW + 3 * DAY_SECS,
        &[s.merchant.clone()],
        USDC,
        None,
        Vec::new(&s.env),
    );
    s.vault.approve_payment(&id);
    assert_eq!(s.token.balance(&s.merchant), 2 * USDC);
}

#[test]
fn pending_per_agent_limit() {
    let s = setup();
    funded_with_threshold(&s);
    for _ in 0..MAX_PENDING_PER_AGENT {
        s.vault
            .request_payment(&s.agent, &s.merchant, &(USDC + 1), &3_600);
    }
    assert_eq!(
        s.vault
            .try_request_payment(&s.agent, &s.merchant, &(USDC + 1), &3_600),
        Err(Ok(Error::TooManyPending))
    );
    assert_eq!(s.vault.get_pending_payments().len(), MAX_PENDING_PER_AGENT);
}

#[test]
fn invalid_threshold_rejected() {
    let s = setup();
    s.vault.deposit(&s.owner, &(50 * USDC));
    let allowlist = [s.merchant.clone()];
    // Negative, equal to per-tx, and above per-tx thresholds are all
    // configuration errors (they could never trigger).
    for threshold in [-1, 5 * USDC, 6 * USDC] {
        let mut list = Vec::new(&s.env);
        list.push_back(allowlist[0].clone());
        let res = s.vault.try_set_policy_v3(
            &s.agent,
            &(5 * USDC),
            &(10 * USDC),
            &(NOW + DAY_SECS),
            &list,
            &threshold,
            &false,
            &0,
            &0,
            &Vec::new(&s.env),
        );
        assert_eq!(res, Err(Ok(Error::InvalidPolicy)), "threshold {threshold}");
    }
}

/// Midnight (UTC) of NOW's day bucket, for office-hours tests.
fn midnight() -> u64 {
    NOW - (NOW % DAY_SECS)
}

fn at_hour(hour: u64) -> u64 {
    midnight() + hour * 3_600
}

fn funded_with_hours(s: &Setup, hours: Option<(u32, u32)>) {
    s.vault.deposit(&s.owner, &(50 * USDC));
    set_policy_v3_for(
        s,
        &s.agent,
        5 * USDC,
        10 * USDC,
        midnight() + 3 * DAY_SECS,
        &[s.merchant.clone()],
        0,
        hours,
        Vec::new(&s.env),
    );
}

#[test]
fn office_hours_window_enforced() {
    let s = setup();
    funded_with_hours(&s, Some((9, 17)));
    // Before opening and at/after closing: refused (end is exclusive).
    for hour in [0u64, 8, 17, 23] {
        s.env.ledger().with_mut(|li| li.timestamp = at_hour(hour));
        assert_eq!(
            s.vault.try_pay(&s.agent, &s.merchant, &USDC),
            Err(Ok(Error::OutsideOfficeHours)),
            "hour {hour}"
        );
    }
    // Start is inclusive; last open hour works.
    for hour in [9u64, 12, 16] {
        s.env.ledger().with_mut(|li| li.timestamp = at_hour(hour));
        s.vault.pay(&s.agent, &s.merchant, &USDC);
    }
    assert_eq!(s.token.balance(&s.merchant), 3 * USDC);
}

#[test]
fn office_hours_wrap_midnight() {
    let s = setup();
    funded_with_hours(&s, Some((22, 6)));
    for hour in [22u64, 23, 0, 5] {
        s.env.ledger().with_mut(|li| li.timestamp = at_hour(hour));
        s.vault.pay(&s.agent, &s.merchant, &USDC);
    }
    for hour in [6u64, 12, 21] {
        s.env.ledger().with_mut(|li| li.timestamp = at_hour(hour));
        assert_eq!(
            s.vault.try_pay(&s.agent, &s.merchant, &USDC),
            Err(Ok(Error::OutsideOfficeHours)),
            "hour {hour}"
        );
    }
    assert_eq!(s.token.balance(&s.merchant), 4 * USDC);
}

#[test]
fn office_hours_disabled_is_24h() {
    let s = setup();
    funded_with_hours(&s, None);
    for hour in [0u64, 3, 12, 23] {
        s.env.ledger().with_mut(|li| li.timestamp = at_hour(hour));
        s.vault.pay(&s.agent, &s.merchant, &USDC);
    }
    assert_eq!(s.token.balance(&s.merchant), 4 * USDC);
}

#[test]
fn invalid_office_hours_rejected() {
    let s = setup();
    s.vault.deposit(&s.owner, &(50 * USDC));
    for (enabled, start, end) in [(true, 9u32, 9u32), (true, 24, 17), (true, 9, 24), (false, 24, 0)] {
        let mut list = Vec::new(&s.env);
        list.push_back(s.merchant.clone());
        let res = s.vault.try_set_policy_v3(
            &s.agent,
            &(5 * USDC),
            &(10 * USDC),
            &(NOW + DAY_SECS),
            &list,
            &0,
            &enabled,
            &start,
            &end,
            &Vec::new(&s.env),
        );
        assert_eq!(
            res,
            Err(Ok(Error::InvalidPolicy)),
            "enabled={enabled} {start}-{end}"
        );
    }
}

#[test]
fn request_outside_hours_approves_inside_hours() {
    let s = setup();
    s.vault.deposit(&s.owner, &(50 * USDC));
    set_policy_v3_for(
        &s,
        &s.agent,
        5 * USDC,
        10 * USDC,
        midnight() + 3 * DAY_SECS,
        &[s.merchant.clone()],
        USDC,
        Some((9, 17)),
        Vec::new(&s.env),
    );
    // 20:00 — outside hours. Direct pay is refused, but the agent may
    // queue an approval request for the morning.
    s.env.ledger().with_mut(|li| li.timestamp = at_hour(20));
    let id = s
        .vault
        .request_payment(&s.agent, &s.merchant, &(2 * USDC), &DAY_SECS);
    // Owner approving at 20:00 still cannot execute outside hours;
    // the request stays pending.
    assert_eq!(
        s.vault.try_approve_payment(&id),
        Err(Ok(Error::OutsideOfficeHours))
    );
    assert_eq!(
        s.vault.get_pending(&id).unwrap().status,
        PendingStatus::Pending
    );
    // Next day 10:00, within TTL: approval executes.
    s.env
        .ledger()
        .with_mut(|li| li.timestamp = at_hour(10) + DAY_SECS);
    s.vault.approve_payment(&id);
    assert_eq!(s.token.balance(&s.merchant), 2 * USDC);
}

/// Fund 50; merchant mapped to "api"; agent A: 5/tx, 10/day, no
/// threshold, category cap api=2/day.
fn funded_with_category(s: &Setup) {
    s.vault.deposit(&s.owner, &(50 * USDC));
    s.vault
        .set_merchant_category(&s.merchant, &Some(sym(s, "api")));
    set_policy_v3_for(
        s,
        &s.agent,
        5 * USDC,
        10 * USDC,
        NOW + 3 * DAY_SECS,
        &[s.merchant.clone()],
        0,
        None,
        caps(s, &[("api", 2 * USDC)]),
    );
}

#[test]
fn category_cap_enforced() {
    let s = setup();
    funded_with_category(&s);
    assert_eq!(
        s.vault.get_merchant_category(&s.merchant),
        Some(sym(&s, "api"))
    );
    s.vault.pay(&s.agent, &s.merchant, &USDC);
    s.vault.pay(&s.agent, &s.merchant, &USDC); // exactly at category cap
    assert_eq!(s.vault.get_category_spend(&s.agent, &sym(&s, "api")), 2 * USDC);
    // Overall daily cap (10) is far away; the category cap refuses.
    assert_eq!(
        s.vault.try_pay(&s.agent, &s.merchant, &1),
        Err(Ok(Error::CategoryCapExceeded))
    );
    assert_eq!(s.token.balance(&s.merchant), 2 * USDC);
}

#[test]
fn category_caps_are_per_agent() {
    let s = setup();
    funded_with_category(&s);
    // Agent B has a tighter api cap (0.5/day) on the same merchant.
    set_policy_v3_for(
        &s,
        &s.agent_b,
        5 * USDC,
        10 * USDC,
        NOW + 3 * DAY_SECS,
        &[s.merchant.clone()],
        0,
        None,
        caps(&s, &[("api", USDC / 2)]),
    );
    s.vault.pay(&s.agent, &s.merchant, &(2 * USDC)); // A exhausts its api cap
    assert_eq!(
        s.vault.try_pay(&s.agent, &s.merchant, &1),
        Err(Ok(Error::CategoryCapExceeded))
    );
    // B's counter is independent.
    s.vault.pay(&s.agent_b, &s.merchant, &(USDC / 2));
    assert_eq!(
        s.vault.try_pay(&s.agent_b, &s.merchant, &1),
        Err(Ok(Error::CategoryCapExceeded))
    );
    assert_eq!(s.vault.get_category_spend(&s.agent, &sym(&s, "api")), 2 * USDC);
    assert_eq!(
        s.vault.get_category_spend(&s.agent_b, &sym(&s, "api")),
        USDC / 2
    );
}

#[test]
fn uncategorized_merchant_rejected_when_caps_configured() {
    let s = setup();
    s.vault.deposit(&s.owner, &(50 * USDC));
    // Merchant is allowlisted but has NO category mapping; the agent
    // has category caps, so the payment cannot be budgeted.
    set_policy_v3_for(
        &s,
        &s.agent,
        5 * USDC,
        10 * USDC,
        NOW + 3 * DAY_SECS,
        &[s.merchant.clone()],
        0,
        None,
        caps(&s, &[("api", 2 * USDC)]),
    );
    assert_eq!(
        s.vault.try_pay(&s.agent, &s.merchant, &USDC),
        Err(Ok(Error::MerchantUncategorized))
    );
    // Mapping it (even to a category with no cap) unblocks payment:
    // mapped-but-uncapped is an explicit owner choice.
    s.vault
        .set_merchant_category(&s.merchant, &Some(sym(&s, "food")));
    s.vault.pay(&s.agent, &s.merchant, &(3 * USDC));
    assert_eq!(s.vault.get_category_spend(&s.agent, &sym(&s, "api")), 0);
    // Clearing the mapping blocks it again.
    s.vault.set_merchant_category(&s.merchant, &None);
    assert_eq!(s.vault.get_merchant_category(&s.merchant), None);
    assert_eq!(
        s.vault.try_pay(&s.agent, &s.merchant, &USDC),
        Err(Ok(Error::MerchantUncategorized))
    );
}

#[test]
fn no_category_caps_means_no_category_checks() {
    let s = setup();
    // v2 policy, unmapped merchant: pays exactly as in v2.
    funded_with_policy(&s);
    s.vault.pay(&s.agent, &s.merchant, &USDC);
    assert_eq!(s.token.balance(&s.merchant), USDC);
}

#[test]
fn category_spend_rolls_over_next_day() {
    let s = setup();
    funded_with_category(&s);
    s.vault.pay(&s.agent, &s.merchant, &(2 * USDC));
    assert_eq!(
        s.vault.try_pay(&s.agent, &s.merchant, &1),
        Err(Ok(Error::CategoryCapExceeded))
    );
    s.env
        .ledger()
        .with_mut(|li| li.timestamp = NOW + DAY_SECS);
    // Effective spend reads 0 on the new day even before paying.
    assert_eq!(s.vault.get_category_spend(&s.agent, &sym(&s, "api")), 0);
    s.vault.pay(&s.agent, &s.merchant, &(2 * USDC));
    assert_eq!(s.vault.get_category_spend(&s.agent, &sym(&s, "api")), 2 * USDC);
}

#[test]
fn approved_payment_counts_toward_category() {
    let s = setup();
    s.vault.deposit(&s.owner, &(50 * USDC));
    s.vault
        .set_merchant_category(&s.merchant, &Some(sym(&s, "api")));
    set_policy_v3_for(
        &s,
        &s.agent,
        5 * USDC,
        10 * USDC,
        NOW + 3 * DAY_SECS,
        &[s.merchant.clone()],
        USDC,
        None,
        caps(&s, &[("api", 2 * USDC)]),
    );
    // Above-threshold request that would break the category cap fails fast.
    assert_eq!(
        s.vault
            .try_request_payment(&s.agent, &s.merchant, &(3 * USDC), &3_600),
        Err(Ok(Error::CategoryCapExceeded))
    );
    let id = s
        .vault
        .request_payment(&s.agent, &s.merchant, &(2 * USDC), &3_600);
    // Request alone counts nothing.
    assert_eq!(s.vault.get_category_spend(&s.agent, &sym(&s, "api")), 0);
    s.vault.approve_payment(&id);
    assert_eq!(s.vault.get_category_spend(&s.agent, &sym(&s, "api")), 2 * USDC);
    assert_eq!(
        s.vault.try_pay(&s.agent, &s.merchant, &1),
        Err(Ok(Error::CategoryCapExceeded))
    );
}

#[test]
fn invalid_category_caps_rejected() {
    let s = setup();
    s.vault.deposit(&s.owner, &(50 * USDC));
    let try_caps = |category_caps: Vec<CategoryCap>| {
        let mut list = Vec::new(&s.env);
        list.push_back(s.merchant.clone());
        s.vault.try_set_policy_v3(
            &s.agent,
            &(5 * USDC),
            &(10 * USDC),
            &(NOW + DAY_SECS),
            &list,
            &0,
            &false,
            &0,
            &0,
            &category_caps,
        )
    };
    assert_eq!(try_caps(caps(&s, &[("api", 0)])), Err(Ok(Error::InvalidPolicy)));
    assert_eq!(try_caps(caps(&s, &[("api", -1)])), Err(Ok(Error::InvalidPolicy)));
    // Category cap above the overall daily cap can never bind.
    assert_eq!(
        try_caps(caps(&s, &[("api", 11 * USDC)])),
        Err(Ok(Error::InvalidPolicy))
    );
    // Duplicate category.
    assert_eq!(
        try_caps(caps(&s, &[("api", USDC), ("api", 2 * USDC)])),
        Err(Ok(Error::InvalidPolicy))
    );
    // Too many categories.
    let mut many = Vec::new(&s.env);
    for i in 0..=MAX_CATEGORY_CAPS {
        many.push_back(CategoryCap {
            category: Symbol::new(&s.env, NAMES[i as usize]),
            daily_cap: USDC,
        });
    }
    assert_eq!(try_caps(many), Err(Ok(Error::InvalidPolicy)));
}

const NAMES: [&str; 17] = [
    "c0", "c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8", "c9", "c10", "c11", "c12", "c13",
    "c14", "c15", "c16",
];

#[test]
fn set_policy_resets_category_spend() {
    let s = setup();
    funded_with_category(&s);
    s.vault.pay(&s.agent, &s.merchant, &(2 * USDC));
    assert_eq!(s.vault.get_category_spend(&s.agent, &sym(&s, "api")), 2 * USDC);
    // Replacing the policy (v3 or v2) resets counters, as in v2.
    set_policy_v3_for(
        &s,
        &s.agent,
        5 * USDC,
        10 * USDC,
        NOW + 3 * DAY_SECS,
        &[s.merchant.clone()],
        0,
        None,
        caps(&s, &[("api", 2 * USDC)]),
    );
    assert_eq!(s.vault.get_category_spend(&s.agent, &sym(&s, "api")), 0);
    s.vault.pay(&s.agent, &s.merchant, &(2 * USDC));
}

#[test]
fn v2_set_policy_clears_v3_extras() {
    let s = setup();
    funded_with_category(&s);
    // Downgrading via the v2 entry point removes threshold/hours/caps.
    set_policy_for(&s, &s.agent, 5 * USDC, 10 * USDC, NOW + 3 * DAY_SECS, &[s.merchant.clone()]);
    let policy = s.vault.get_policy(&s.agent).unwrap();
    assert_eq!(policy.approval_threshold, 0);
    assert!(!policy.hours_enabled);
    assert_eq!(policy.category_caps.len(), 0);
    assert_eq!(s.vault.get_category_spend(&s.agent, &sym(&s, "api")), 0);
    s.vault.pay(&s.agent, &s.merchant, &(3 * USDC));
}

#[test]
fn max_agents_enforced() {
    let s = setup();
    s.vault.deposit(&s.owner, &(50 * USDC));
    for _ in 0..MAX_AGENTS {
        let agent = Address::generate(&s.env);
        set_policy_for(&s, &agent, USDC, 2 * USDC, NOW + DAY_SECS, &[s.merchant.clone()]);
    }
    assert_eq!(s.vault.get_agents().len(), MAX_AGENTS);
    let extra = Address::generate(&s.env);
    let mut list = Vec::new(&s.env);
    list.push_back(s.merchant.clone());
    assert_eq!(
        s.vault
            .try_set_policy(&extra, &USDC, &(2 * USDC), &(NOW + DAY_SECS), &list),
        Err(Ok(Error::TooManyAgents))
    );
    // Replacing an existing agent's policy still works at the cap.
    let first = s.vault.get_agents().get(0).unwrap();
    set_policy_for(&s, &first, USDC, 2 * USDC, NOW + DAY_SECS, &[s.merchant.clone()]);
}

#[test]
fn deposit_withdraw_invalid_amounts() {
    let s = setup();
    assert_eq!(
        s.vault.try_deposit(&s.owner, &0),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        s.vault.try_deposit(&s.owner, &-1),
        Err(Ok(Error::InvalidAmount))
    );
    s.vault.deposit(&s.owner, &(10 * USDC));
    assert_eq!(
        s.vault.try_withdraw(&s.owner, &(11 * USDC)),
        Err(Ok(Error::InsufficientBalance))
    );
    assert_eq!(
        s.vault.try_pay(&s.agent, &s.merchant, &0),
        Err(Ok(Error::InvalidAmount))
    );
}

/// Pin the pending/approved event wire shapes for dashboards: topics
/// ("pending"/"approved", agent, merchant), vec data. Approval also
/// emits the standard `pay` event merchant servers verify.
#[test]
fn pending_and_approved_event_wire_format() {
    let s = setup();
    funded_with_threshold(&s);
    let id = s
        .vault
        .request_payment(&s.agent, &s.merchant, &(2 * USDC), &3_600);
    assert_eq!(
        s.env.events().all().filter_by_contract(&s.vault.address),
        vec![
            &s.env,
            (
                s.vault.address.clone(),
                (
                    Symbol::new(&s.env, "pending"),
                    s.agent.clone(),
                    s.merchant.clone()
                )
                    .into_val(&s.env),
                (id, 2 * USDC, NOW + 3_600).into_val(&s.env),
            ),
        ]
    );
    s.vault.approve_payment(&id);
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
                (2 * USDC).into_val(&s.env),
            ),
            (
                s.vault.address.clone(),
                (
                    Symbol::new(&s.env, "approved"),
                    s.agent.clone(),
                    s.merchant.clone()
                )
                    .into_val(&s.env),
                (id, 2 * USDC).into_val(&s.env),
            ),
        ]
    );
}

// ---------- v4 ----------
#[contract]
pub struct MockOracle;
#[contractimpl]
impl MockOracle {
    pub fn decimals(_env: Env) -> u32 { 14 }
    pub fn lastprice(env: Env, _asset: OracleAsset) -> Option<PriceData> {
        // $2.00 at 14 decimals, fresh at ledger time.
        Some(PriceData { price: 200_000_000_000_000, timestamp: env.ledger().timestamp() })
    }
}

#[test]
fn auto_freeze_velocity() {
    let s = setup(); funded_with_policy(&s);
    s.vault.set_freeze_config(&s.agent, &2, &3600, &600);
    s.vault.pay(&s.agent, &s.merchant, &(USDC / 10));
    s.vault.pay(&s.agent, &s.merchant, &(USDC / 10));
    // Third within window trips freeze: call succeeds, no funds move.
    s.vault.pay(&s.agent, &s.merchant, &(USDC / 10));
    assert_eq!(s.token.balance(&s.merchant), USDC / 5);
    let st = s.vault.get_freeze_state(&s.agent).unwrap();
    assert!(st.frozen_until > NOW);
    assert_eq!(s.vault.try_pay(&s.agent, &s.merchant, &1), Err(Ok(Error::Frozen)));
    s.vault.unfreeze(&s.agent);
    s.vault.pay(&s.agent, &s.merchant, &(USDC / 10));
    assert_eq!(s.token.balance(&s.merchant), USDC / 5 + USDC / 10);
}

#[test]
fn usd_caps_via_oracle() {
    let s = setup(); funded_with_policy(&s);
    let oracle_id = s.env.register(MockOracle, ());
    s.vault.set_oracle(&Some(oracle_id), &Symbol::new(&s.env, "USDC"));
    // Token priced $2: 0.4 token = $0.80 > $0.50 per-tx USD cap.
    s.vault.set_usd_caps(&s.agent, &(USDC / 2), &(2 * USDC));
    assert_eq!(s.vault.try_pay(&s.agent, &s.merchant, &(USDC * 4 / 10)), Err(Ok(Error::UsdCapExceeded)));
    s.vault.pay(&s.agent, &s.merchant, &(USDC / 5)); // $0.40 ok
    // Daily USD: spent $0.40 + $0.40 = $0.80 ok, next exceeds $1.00? cap is 2*USDC=$2
    s.vault.pay(&s.agent, &s.merchant, &(USDC / 5));
    assert_eq!(s.token.balance(&s.merchant), USDC * 2 / 5);
}

#[test]
fn multisig_config_validation() {
    let s = setup(); funded_with_policy(&s);
    let signers = Vec::from_array(&s.env, [s.stranger.clone()]);
    // threshold must equal signer count (N-of-N)
    assert_eq!(s.vault.try_set_multisig(&signers, &0), Err(Ok(Error::InvalidConfig)));
    s.vault.set_multisig(&signers, &1);
    assert_eq!(s.vault.get_multisig().unwrap().threshold, 1);
    // mock_all_auths: owner+cosigner both authorized in tests
    s.vault.withdraw(&s.owner, &USDC);
    s.vault.set_multisig(&Vec::new(&s.env), &0);
    assert_eq!(s.vault.get_multisig().unwrap().signers.len(), 0);
}

#[test]
fn deadman_switch() {
    let s = setup(); funded_with_policy(&s);
    s.vault.set_deadman(&Some(s.stranger.clone()), &3600);
    assert_eq!(s.vault.try_trigger_deadman(), Err(Ok(Error::DeadmanNotDue)));
    s.env.ledger().with_mut(|li| li.timestamp = NOW + 3601);
    s.vault.trigger_deadman();
    assert_eq!(s.token.balance(&s.stranger), 50 * USDC);
    assert_eq!(s.vault.balance(), 0);
}

#[test]
fn subscription_executes_when_due() {
    let s = setup(); funded_with_policy(&s);
    let id = s.vault.create_subscription(&s.agent, &s.merchant, &(USDC / 10), &3600, &NOW, &(NOW + DAY_SECS));
    s.vault.execute_subscription(&id);
    assert_eq!(s.token.balance(&s.merchant), USDC / 10);
    assert_eq!(s.vault.try_execute_subscription(&id), Err(Ok(Error::SubscriptionNotDue)));
    s.env.ledger().with_mut(|li| li.timestamp = NOW + 3600);
    s.vault.execute_subscription(&id);
    assert_eq!(s.token.balance(&s.merchant), USDC / 5);
    s.vault.cancel_subscription(&id);
    s.env.ledger().with_mut(|li| li.timestamp = NOW + 7200);
    assert_eq!(s.vault.try_execute_subscription(&id), Err(Ok(Error::SubscriptionInactive)));
}

#[test]
fn escrow_hold_release_refund() {
    let s = setup(); funded_with_policy(&s);
    let id = s.vault.escrow_hold(&s.agent, &s.merchant, &(USDC / 2), &(NOW + 600), &(NOW + 3600));
    assert_eq!(s.vault.escrow_reserved(), USDC / 2);
    assert_eq!(s.vault.available_balance(), 50 * USDC - USDC / 2);
    assert_eq!(s.token.balance(&s.merchant), 0);
    // owner releases early
    s.vault.escrow_release(&id);
    assert_eq!(s.token.balance(&s.merchant), USDC / 2);
    assert_eq!(s.vault.escrow_reserved(), 0);
    assert_eq!(s.vault.try_escrow_release(&id), Err(Ok(Error::EscrowNotHeld)));
    let id2 = s.vault.escrow_hold(&s.agent, &s.merchant, &(USDC / 4), &(NOW + 600), &(NOW + 3600));
    s.vault.escrow_refund(&id2);
    assert_eq!(s.vault.escrow_reserved(), 0);
    assert_eq!(s.token.balance(&s.merchant), USDC / 2);
}

#[test]
fn budget_link_one_time() {
    let s = setup(); funded_with_policy(&s);
    let secret = Bytes::from_array(&s.env, b"leash-secret-code-1");
    let hash = s.env.crypto().sha256(&secret).to_bytes();
    let id = s.vault.create_budget_link(&s.agent, &s.merchant, &(USDC / 4), &(NOW + 3600), &hash);
    let wrong = Bytes::from_array(&s.env, b"wrong");
    assert_eq!(s.vault.try_redeem_budget_link(&id, &wrong), Err(Ok(Error::InvalidCode)));
    s.vault.redeem_budget_link(&id, &secret);
    assert_eq!(s.token.balance(&s.merchant), USDC / 4);
    assert_eq!(s.vault.try_redeem_budget_link(&id, &secret), Err(Ok(Error::BudgetLinkRedeemed)));
}

// ---------- v5 ----------
fn ref_hash(s: &Setup) -> BytesN<32> {
    s.env.crypto().sha256(&Bytes::from_array(&s.env, b"order-123")).to_bytes()
}

/// A may pay merchant + B; B may pay merchant. Vault funded 50.
fn funded_agent_pair(s: &Setup) {
    s.vault.deposit(&s.owner, &(50 * USDC));
    set_policy_for(s, &s.agent, USDC, 2 * USDC, NOW + 3 * DAY_SECS,
        &[s.merchant.clone(), s.agent_b.clone()]);
    set_policy_for(s, &s.agent_b, USDC, 2 * USDC, NOW + 3 * DAY_SECS,
        &[s.merchant.clone()]);
}

#[test]
fn pay_agent_happy_and_counted_on_payer() {
    let s = setup(); funded_agent_pair(&s);
    s.vault.pay_agent(&s.agent, &s.agent_b, &(USDC / 2));
    assert_eq!(s.token.balance(&s.agent_b), USDC / 2);
    assert_eq!(s.vault.balance(), 50 * USDC - USDC / 2);
    assert_eq!(s.vault.get_policy(&s.agent).unwrap().spent_today, USDC / 2);
    assert_eq!(s.vault.get_policy(&s.agent_b).unwrap().spent_today, 0);
    // Daily cap binds agent-to-agent too.
    s.vault.pay_agent(&s.agent, &s.agent_b, &USDC);
    assert_eq!(s.vault.try_pay_agent(&s.agent, &s.agent_b, &(USDC / 2 + 1)),
        Err(Ok(Error::DailyCapExceeded)));
}

#[test]
fn pay_agent_rejections() {
    let s = setup(); funded_agent_pair(&s);
    // Self, unregistered recipient, zero amount.
    assert_eq!(s.vault.try_pay_agent(&s.agent, &s.agent, &1),
        Err(Ok(Error::SelfPayment)));
    assert_eq!(s.vault.try_pay_agent(&s.agent, &s.stranger, &1),
        Err(Ok(Error::RecipientNotAgent)));
    assert_eq!(s.vault.try_pay_agent(&s.agent, &s.agent_b, &0),
        Err(Ok(Error::InvalidAmount)));
    // Recipient not on payer allowlist (B cannot pay A: A not allowlisted for B).
    assert_eq!(s.vault.try_pay_agent(&s.agent_b, &s.agent, &1),
        Err(Ok(Error::MerchantNotAllowed)));
    // Per-tx cap.
    assert_eq!(s.vault.try_pay_agent(&s.agent, &s.agent_b, &(USDC + 1)),
        Err(Ok(Error::PerTxCapExceeded)));
    // Revoked recipient blocked.
    s.vault.revoke(&s.agent_b);
    assert_eq!(s.vault.try_pay_agent(&s.agent, &s.agent_b, &1),
        Err(Ok(Error::Revoked)));
    // Revoked payer blocked (reinstate B first).
    set_policy_for(&s, &s.agent_b, USDC, 2 * USDC, NOW + 3 * DAY_SECS, &[s.merchant.clone()]);
    s.vault.revoke(&s.agent);
    assert_eq!(s.vault.try_pay_agent(&s.agent, &s.agent_b, &1),
        Err(Ok(Error::Revoked)));
    assert_eq!(s.token.balance(&s.agent_b), 0);
}

#[test]
fn pay_agent_threshold_and_reputation_bind() {
    let s = setup();
    s.vault.deposit(&s.owner, &(50 * USDC));
    set_policy_v3_for(&s, &s.agent, 5 * USDC, 10 * USDC, NOW + 3 * DAY_SECS,
        &[s.agent_b.clone()], USDC, None, Vec::new(&s.env));
    set_policy_for(&s, &s.agent_b, USDC, 2 * USDC, NOW + 3 * DAY_SECS, &[s.merchant.clone()]);
    assert_eq!(s.vault.try_pay_agent(&s.agent, &s.agent_b, &(USDC + 1)),
        Err(Ok(Error::ApprovalRequired)));
    s.vault.set_merchant_reputation(&s.agent_b, &10, &true);
    assert_eq!(s.vault.try_pay_agent(&s.agent, &s.agent_b, &USDC),
        Err(Ok(Error::LowReputation)));
}

#[test]
fn topup_execute_pulls_allowance_and_skips_missed() {
    let s = setup(); funded_with_policy(&s); // vault 50, owner 50 left
    // No config yet.
    assert_eq!(s.vault.try_execute_topup(), Err(Ok(Error::TopupNotSet)));
    s.vault.set_topup(&(5 * USDC), &3600, &NOW, &0);
    // Owner grants SAC allowance to the vault (required in prod).
    let exp = s.env.ledger().sequence() + 100_000;
    s.token.approve(&s.owner, &s.vault.address, &(20 * USDC), &exp);
    // Execute 3 intervals late: one pull, schedule skips past now.
    s.env.ledger().with_mut(|li| li.timestamp = NOW + 3 * 3600 + 10);
    assert_eq!(s.vault.execute_topup(), 5 * USDC);
    assert_eq!(s.vault.balance(), 55 * USDC);
    let cfg = s.vault.get_topup().unwrap();
    assert_eq!(cfg.spent_total, 5 * USDC);
    assert_eq!(cfg.next_due, NOW + 4 * 3600);
    assert_eq!(s.vault.try_execute_topup(), Err(Ok(Error::TopupNotDue)));
    // Cancel disables; spent_total preserved across reconfigure.
    s.vault.cancel_topup();
    s.env.ledger().with_mut(|li| li.timestamp = NOW + 5 * 3600);
    assert_eq!(s.vault.try_execute_topup(), Err(Ok(Error::TopupDisabled)));
    s.vault.set_topup(&(5 * USDC), &3600, &(NOW + 5 * 3600), &0);
    assert_eq!(s.vault.get_topup().unwrap().spent_total, 5 * USDC);
}

#[test]
fn topup_max_total_partial_final_pull() {
    let s = setup(); funded_with_policy(&s);
    s.vault.set_topup(&(5 * USDC), &60, &NOW, &(12 * USDC));
    let exp = s.env.ledger().sequence() + 100_000;
    s.token.approve(&s.owner, &s.vault.address, &(20 * USDC), &exp);
    assert_eq!(s.vault.execute_topup(), 5 * USDC);
    s.env.ledger().with_mut(|li| li.timestamp = NOW + 60);
    assert_eq!(s.vault.execute_topup(), 5 * USDC);
    s.env.ledger().with_mut(|li| li.timestamp = NOW + 120);
    // Final pull is partial (2) to land exactly on max_total, then off.
    assert_eq!(s.vault.execute_topup(), 2 * USDC);
    let cfg = s.vault.get_topup().unwrap();
    assert_eq!(cfg.spent_total, 12 * USDC);
    assert!(!cfg.enabled);
    assert_eq!(s.vault.balance(), 62 * USDC);
    s.env.ledger().with_mut(|li| li.timestamp = NOW + 180);
    assert_eq!(s.vault.try_execute_topup(), Err(Ok(Error::TopupDisabled)));
    // Invalid configs.
    assert_eq!(s.vault.try_set_topup(&0, &60, &NOW, &0), Err(Ok(Error::InvalidConfig)));
    assert_eq!(s.vault.try_set_topup(&USDC, &59, &NOW, &0), Err(Ok(Error::InvalidConfig)));
    assert_eq!(s.vault.try_set_topup(&(5 * USDC), &60, &NOW, &USDC), Err(Ok(Error::InvalidConfig)));
}

#[test]
fn policy_history_and_rollback_preserves_counters() {
    let s = setup(); funded_with_policy(&s); // 1/tx 2/day
    assert_eq!(s.vault.get_policy_versions(&s.agent).len(), 0);
    s.vault.pay(&s.agent, &s.merchant, &USDC); // spent 1
    // Replace: snapshot v1 = original policy.
    set_policy_for(&s, &s.agent, USDC / 2, USDC, NOW + 3 * DAY_SECS, &[s.merchant.clone()]);
    let versions = s.vault.get_policy_versions(&s.agent);
    assert_eq!(versions.len(), 1);
    assert_eq!(versions.get(0).unwrap().version, 1);
    assert_eq!(versions.get(0).unwrap().policy.per_tx_cap, USDC);
    // Spend under new policy, then roll back to v1.
    s.vault.pay(&s.agent, &s.merchant, &(USDC / 2)); // spent_today 0.5 (reset by set)
    s.vault.rollback_policy(&s.owner, &s.agent, &1);
    let p = s.vault.get_policy(&s.agent).unwrap();
    assert_eq!(p.per_tx_cap, USDC);          // restored
    assert_eq!(p.daily_cap, 2 * USDC);       // restored
    assert_eq!(p.spent_today, USDC / 2);     // NOT restored/reset
    // Pre-rollback policy was snapshotted as v2; rollback is undoable.
    assert_eq!(s.vault.get_policy_versions(&s.agent).len(), 2);
    s.vault.rollback_policy(&s.owner, &s.agent, &2);
    assert_eq!(s.vault.get_policy(&s.agent).unwrap().per_tx_cap, USDC / 2);
    // Unknown version / unknown agent.
    assert_eq!(s.vault.try_rollback_policy(&s.owner, &s.agent, &99),
        Err(Ok(Error::PolicyVersionNotFound)));
    assert_eq!(s.vault.try_rollback_policy(&s.stranger, &s.agent, &1),
        Err(Ok(Error::Unauthorized)));
}

#[test]
fn policy_history_capped_at_16() {
    let s = setup(); funded_with_policy(&s);
    for i in 0..20 {
        set_policy_for(&s, &s.agent, USDC, (2 + i) * USDC, NOW + 3 * DAY_SECS, &[s.merchant.clone()]);
    }
    let versions = s.vault.get_policy_versions(&s.agent);
    assert_eq!(versions.len(), MAX_POLICY_VERSIONS);
    // Oldest dropped; numbers monotonic (20 snapshots, keep 5..=20).
    assert_eq!(versions.get(0).unwrap().version, 5);
    assert_eq!(versions.get(15).unwrap().version, 20);
}

#[test]
fn team_roles_admin_delegation() {
    let s = setup(); funded_with_threshold(&s);
    let admin = Address::generate(&s.env);
    let watcher = Address::generate(&s.env);
    s.vault.set_role(&admin, &Role::Admin);
    s.vault.set_role(&watcher, &Role::Watcher);
    s.vault.set_role(&s.stranger, &Role::Viewer);
    assert_eq!(s.vault.get_role(&admin), Role::Admin);
    assert_eq!(s.vault.get_role(&s.owner), Role::Admin); // superuser reads Admin
    assert_eq!(s.vault.get_role(&s.merchant), Role::None);
    assert_eq!(s.vault.list_team().len(), 3);
    // Owner cannot be roled.
    assert_eq!(s.vault.try_set_role(&s.owner, &Role::Viewer), Err(Ok(Error::InvalidConfig)));
    // Admin: set policy, approve, revoke, unfreeze.
    let allowlist = Vec::from_array(&s.env, [s.merchant.clone()]);
    s.vault.set_policy_as(&admin, &s.agent_b, &USDC, &(2 * USDC), &(NOW + DAY_SECS), &allowlist);
    let id = s.vault.request_payment(&s.agent, &s.merchant, &(2 * USDC), &3600);
    s.vault.approve_payment_as(&admin, &id);
    assert_eq!(s.token.balance(&s.merchant), 2 * USDC);
    s.vault.revoke_as(&admin, &s.agent_b);
    assert!(s.vault.get_policy(&s.agent_b).unwrap().revoked);
    s.vault.unfreeze_as(&admin, &s.agent);
    // Watcher/Viewer/stranger: no on-chain power.
    for caller in [&watcher, &s.stranger, &s.merchant] {
        assert_eq!(s.vault.try_revoke_as(caller, &s.agent), Err(Ok(Error::Unauthorized)));
        assert_eq!(s.vault.try_set_policy_as(caller, &s.agent, &USDC, &(2 * USDC), &(NOW + DAY_SECS), &allowlist),
            Err(Ok(Error::Unauthorized)));
        assert_eq!(s.vault.try_approve_payment_as(caller, &id), Err(Ok(Error::Unauthorized)));
    }
    // Removing a role drops it from the registry and its powers.
    s.vault.set_role(&admin, &Role::None);
    assert_eq!(s.vault.get_role(&admin), Role::None);
    assert_eq!(s.vault.list_team().len(), 2);
    assert_eq!(s.vault.try_revoke_as(&admin, &s.agent), Err(Ok(Error::Unauthorized)));
}

#[test]
fn admin_rollback_and_reject() {
    let s = setup(); funded_with_threshold(&s);
    let admin = Address::generate(&s.env);
    s.vault.set_role(&admin, &Role::Admin);
    set_policy_for(&s, &s.agent, USDC, 2 * USDC, NOW + 3 * DAY_SECS, &[s.merchant.clone()]);
    s.vault.rollback_policy(&admin, &s.agent, &1);
    assert_eq!(s.vault.get_policy(&s.agent).unwrap().per_tx_cap, 5 * USDC);
    let id = s.vault.request_payment(&s.agent, &s.merchant, &(2 * USDC), &3600);
    s.vault.reject_payment_as(&admin, &id);
    assert_eq!(s.vault.get_pending(&id).unwrap().status, PendingStatus::Rejected);
}

#[test]
fn merchant_reputation_gates_pay_paths() {
    let s = setup(); funded_with_policy(&s);
    // Unscored merchant allowed even with a minimum set.
    s.vault.set_min_reputation(&80);
    s.vault.pay(&s.agent, &s.merchant, &(USDC / 10));
    // Scored below minimum blocked; at minimum allowed.
    s.vault.set_merchant_reputation(&s.merchant, &50, &false);
    assert_eq!(s.vault.try_pay(&s.agent, &s.merchant, &1), Err(Ok(Error::LowReputation)));
    s.vault.set_merchant_reputation(&s.merchant, &80, &false);
    s.vault.pay(&s.agent, &s.merchant, &(USDC / 10));
    // Flagged blocked even with minimum off.
    s.vault.set_min_reputation(&0);
    s.vault.set_merchant_reputation(&s.merchant, &100, &true);
    assert_eq!(s.vault.try_pay(&s.agent, &s.merchant, &1), Err(Ok(Error::LowReputation)));
    // Clearing returns to unscored = allowed.
    s.vault.clear_merchant_reputation(&s.merchant);
    assert_eq!(s.vault.get_merchant_reputation(&s.merchant), None);
    s.vault.pay(&s.agent, &s.merchant, &(USDC / 10));
    // Score bounds.
    assert_eq!(s.vault.try_set_merchant_reputation(&s.merchant, &101, &false),
        Err(Ok(Error::InvalidConfig)));
    assert_eq!(s.vault.try_set_min_reputation(&101), Err(Ok(Error::InvalidConfig)));
    assert_eq!(s.token.balance(&s.merchant), USDC * 3 / 10);
}

#[test]
fn refund_approve_reject_cancel() {
    let s = setup(); funded_with_policy(&s);
    s.vault.pay(&s.agent, &s.merchant, &USDC);
    let vault_before = s.vault.balance();
    // Agent files; stranger cannot file for the agent.
    assert_eq!(s.vault.try_request_refund(&s.stranger, &s.agent, &s.merchant, &USDC, &ref_hash(&s)),
        Err(Ok(Error::Unauthorized)));
    let id = s.vault.request_refund(&s.agent, &s.agent, &s.merchant, &USDC, &ref_hash(&s));
    assert_eq!(s.vault.get_pending_refunds().len(), 1);
    // Merchant approves: funds return to vault pool, counter untouched.
    s.vault.approve_refund(&id);
    assert_eq!(s.vault.balance(), vault_before + USDC);
    assert_eq!(s.token.balance(&s.merchant), 0);
    assert_eq!(s.vault.get_policy(&s.agent).unwrap().spent_today, USDC);
    assert_eq!(s.vault.get_refund(&id).unwrap().status, RefundStatus::Approved);
    assert_eq!(s.vault.get_pending_refunds().len(), 0);
    // No double-approve / reject-after-approve.
    assert_eq!(s.vault.try_approve_refund(&id), Err(Ok(Error::RefundNotPending)));
    assert_eq!(s.vault.try_reject_refund(&id), Err(Ok(Error::RefundNotPending)));
    // Reject path.
    let id2 = s.vault.request_refund(&s.owner, &s.agent, &s.merchant, &(USDC / 2), &ref_hash(&s));
    s.vault.reject_refund(&id2);
    assert_eq!(s.vault.get_refund(&id2).unwrap().status, RefundStatus::Rejected);
    // Cancel: only requester/owner.
    let id3 = s.vault.request_refund(&s.agent, &s.agent, &s.merchant, &(USDC / 2), &ref_hash(&s));
    assert_eq!(s.vault.try_cancel_refund(&s.stranger, &id3), Err(Ok(Error::Unauthorized)));
    s.vault.cancel_refund(&s.owner, &id3);
    assert_eq!(s.vault.get_refund(&id3).unwrap().status, RefundStatus::Cancelled);
    // Unknown id / bad amount / unknown agent.
    assert_eq!(s.vault.try_approve_refund(&99), Err(Ok(Error::RefundNotFound)));
    assert_eq!(s.vault.try_request_refund(&s.agent, &s.agent, &s.merchant, &0, &ref_hash(&s)),
        Err(Ok(Error::InvalidAmount)));
    assert_eq!(s.vault.try_request_refund(&s.stranger, &s.stranger, &s.merchant, &USDC, &ref_hash(&s)),
        Err(Ok(Error::NoPolicy)));
}

#[test]
fn v5_version_getter() {
    let s = setup();
    assert_eq!(s.vault.version(), 5);
}

#[test]
fn topup_reconfigure_below_spent_rejected() {
    let s = setup(); funded_with_policy(&s);
    s.vault.set_topup(&(5 * USDC), &60, &NOW, &(12 * USDC));
    let exp = s.env.ledger().sequence() + 100_000;
    s.token.approve(&s.owner, &s.vault.address, &(20 * USDC), &exp);
    s.vault.execute_topup(); // spent_total 5
    // max_total at/below already-spent total is a config error.
    assert_eq!(s.vault.try_set_topup(&USDC, &60, &NOW, &(5 * USDC)),
        Err(Ok(Error::InvalidConfig)));
    assert_eq!(s.vault.try_set_topup(&USDC, &60, &NOW, &(4 * USDC)),
        Err(Ok(Error::InvalidConfig)));
}
