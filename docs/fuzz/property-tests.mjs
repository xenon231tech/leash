#!/usr/bin/env node
// Property tests over docs/fuzz/policy-model.mjs (the v2 spec model).
// Seeded PRNG: failures reproduce exactly. Run: node docs/fuzz/property-tests.mjs
// Invariants checked after EVERY operation:
//  I1 balance >= 0 and conservation: deposits - withdrawals - pays = balance
//  I2 for every agent whose day_bucket is today: spent_today <= daily_cap
//  I3 a successful pay was within per-tx cap, allowlisted, not revoked,
//     not expired, and <= balance before (checked against pre-state)
//  I4 a failed pay changes no policy counter and no balance
//     (except the day-bucket rollover write, which the contract also
//     rolls back on failure — model note: model mutates bucket before
//     DailyCapExceeded/InsufficientBalance checks; on-chain that write
//     is rolled back with the failed tx. I4 therefore allows bucket
//     rollover in the model but asserts spent/balance unchanged.)
//  I5 registry: <= 64 agents, no duplicates, every registered agent has a policy
//  I6 isolation: pay/revoke/set_policy for agent A never changes agent B's policy
import assert from "node:assert/strict";
import { VaultModel, DAY_SECS } from "./policy-model.mjs";

// mulberry32, seeded
let s = 0x1ea5_2026 >>> 0;
const rnd = () => {
  s = (s + 0x6d2b79f5) >>> 0;
  let t = s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const amount = () => pick([0n, -1n, 1n, 7n, 100n, 999n, 10_000n, 50_000n, 10_000_000n, 2n ** 100n]);

const AGENTS = ["agentA", "agentB", "agentC", "stranger"];
const MERCHANTS = ["merchant1", "merchant2", "stranger", "agentA"]; // incl. self-pay attempt

function runSequence(ops) {
  const v = new VaultModel("owner", "USDC");
  v.now = 1_797_000_000n;
  let deposits = 0n, withdrawals = 0n, pays = 0n, okPays = 0;
  const snap = () => JSON.stringify([...v.policies].map(([a, p]) =>
    [a, p.spent_today.toString(), p.day_bucket.toString(), p.revoked, p.daily_cap.toString()]));

  for (let i = 0; i < ops; i++) {
    const before = snap();
    const balBefore = v.balance;
    const roll = rnd();
    let touched = null;

    if (roll < 0.12) { // time travel: seconds to 3 days, sometimes exactly to midnight
      v.now += pick([1n, 60n, 3600n, DAY_SECS - (v.now % DAY_SECS), DAY_SECS, 3n * DAY_SECS]);
    } else if (roll < 0.24) {
      const a = amount();
      if (v.deposit("owner", a) === null) deposits += a;
    } else if (roll < 0.44) {
      touched = pick(AGENTS);
      const perTx = pick([100n, 1000n, 10_000n, 0n, -5n]);
      const daily = pick([100n, 1000n, 5000n, 20_000n, 0n]);
      const expiry = v.now + pick([-1n, 0n, 1n, 3600n, 7n * DAY_SECS]);
      const allow = MERCHANTS.filter(() => rnd() < 0.5);
      v.setPolicy(touched, perTx, daily, expiry, allow);
    } else if (roll < 0.52) {
      touched = pick(AGENTS);
      v.revoke(touched);
    } else if (roll < 0.58) {
      const a = amount();
      if (v.withdraw("owner", a) === null) withdrawals += a;
    } else {
      touched = pick(AGENTS);
      const merchant = pick(MERCHANTS);
      const a = amount();
      const pre = v.policies.get(touched)
        ? { ...v.policies.get(touched), allowlist: [...v.policies.get(touched).allowlist] }
        : null;
      const err = v.pay(touched, merchant, a);
      if (err === null) {
        okPays++; pays += a;
        // I3
        assert.ok(pre && !pre.revoked, `I3 revoked paid at op ${i}`);
        assert.ok(v.now < pre.expiry, `I3 expired paid at op ${i}`);
        assert.ok(a > 0n && a <= pre.per_tx_cap, `I3 per-tx breached at op ${i}`);
        assert.ok(pre.allowlist.includes(merchant), `I3 non-allowlisted paid at op ${i}`);
        assert.ok(a <= balBefore, `I3 over-balance paid at op ${i}`);
      } else {
        // I4 (balance + spent unchanged; bucket rollover write allowed, see header)
        assert.equal(v.balance, balBefore, `I4 failed pay moved balance at op ${i} (${err})`);
        const post = v.policies.get(touched);
        if (pre && post && post.day_bucket === pre.day_bucket)
          assert.equal(post.spent_today, pre.spent_today, `I4 failed pay moved spent at op ${i} (${err})`);
      }
    }

    // I1, I2, I5 after every op
    assert.ok(v.balance >= 0n, `I1 negative balance op ${i}`);
    assert.equal(deposits - withdrawals - pays, v.balance, `I1 conservation op ${i}`);
    const today = v.now / DAY_SECS;
    for (const [, p] of v.policies)
      if (p.day_bucket === today)
        assert.ok(p.spent_today <= p.daily_cap, `I2 daily cap breached op ${i}`);
    assert.ok(v.agents.length <= 64, `I5 registry over cap op ${i}`);
    assert.equal(new Set(v.agents).size, v.agents.length, `I5 duplicate agent op ${i}`);
    for (const a of v.agents) assert.ok(v.policies.has(a), `I5 registered without policy op ${i}`);

    // I6 isolation: only `touched` agent's row may differ
    if (touched !== null && before !== snap()) {
      const bMap = new Map(JSON.parse(before).map((r) => [r[0], JSON.stringify(r)]));
      for (const row of JSON.parse(snap()))
        if (row[0] !== touched && bMap.has(row[0]))
          assert.equal(JSON.stringify(row), bMap.get(row[0]), `I6 isolation breached op ${i}`);
    }
  }
  return { okPays, balance: v.balance };
}

// Deterministic boundary cases (mirror + extend test.rs)
{
  const v = new VaultModel("owner", "USDC");
  v.now = 1_797_000_000n;
  v.deposit("owner", 1_000_000n);
  assert.equal(v.setPolicy("a", 100n, 250n, v.now + DAY_SECS, ["m"]), null);
  assert.equal(v.pay("a", "m", 100n), null);
  assert.equal(v.pay("a", "m", 100n), null);
  assert.equal(v.pay("a", "m", 51n), "DailyCapExceeded"); // 200+51 > 250
  assert.equal(v.pay("a", "m", 50n), null); // exactly at cap
  assert.equal(v.pay("a", "m", 1n), "DailyCapExceeded");
  // midnight rollover: full daily cap available again (2x-in-minutes is by design)
  v.now += DAY_SECS - (v.now % DAY_SECS);
  assert.equal(v.pay("a", "m", 100n), null);
  // expiry boundary: now == expiry is expired
  const v2 = new VaultModel("owner", "USDC");
  v2.now = 1_797_000_000n;
  v2.deposit("owner", 1000n);
  v2.setPolicy("a", 100n, 100n, v2.now + 10n, ["m"]);
  v2.now += 10n;
  assert.equal(v2.pay("a", "m", 1n), "Expired");
  // set_policy replacement resets the daily counter (documented v2 semantics)
  const v3 = new VaultModel("owner", "USDC");
  v3.now = 1_797_000_000n;
  v3.deposit("owner", 10_000n);
  v3.setPolicy("a", 100n, 100n, v3.now + DAY_SECS, ["m"]);
  assert.equal(v3.pay("a", "m", 100n), null);
  assert.equal(v3.pay("a", "m", 1n), "DailyCapExceeded");
  v3.setPolicy("a", 100n, 100n, v3.now + DAY_SECS, ["m"]); // identical policy re-set
  assert.equal(v3.pay("a", "m", 100n), null); // counter was reset: 200 spent in one day
  // registry cap
  const v4 = new VaultModel("owner", "USDC");
  v4.now = 1_797_000_000n;
  for (let i = 0; i < 64; i++)
    assert.equal(v4.setPolicy(`agent${i}`, 1n, 1n, v4.now + DAY_SECS, []), null);
  assert.equal(v4.setPolicy("agent64", 1n, 1n, v4.now + DAY_SECS, []), "TooManyAgents");
  assert.equal(v4.setPolicy("agent0", 2n, 2n, v4.now + DAY_SECS, []), null); // replace still ok
  console.log("boundary cases: PASS");
}

let totalOk = 0;
for (let seq = 0; seq < 40; seq++) totalOk += runSequence(5_000).okPays;
console.log(`property sequences: 40 x 5000 ops = 200,000 ops, ${totalOk} successful pays, all invariants held`);
console.log("seed 0x1ea52026 (mulberry32) — deterministic, rerun reproduces exactly");
