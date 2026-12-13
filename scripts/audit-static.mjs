#!/usr/bin/env node
// Static audit checks for contracts/leash-vault/src/lib.rs (phase 7).
// Read-only: parses source text, never builds or touches contracts/.
// This is a lint-level tripwire, NOT a security proof. See
// docs/SECURITY-AUDIT.md for the manual review it accompanies.
// Usage: node scripts/audit-static.mjs [--json]
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const lib = readFileSync(join(root, "contracts/leash-vault/src/lib.rs"), "utf8");
const test = readFileSync(join(root, "contracts/leash-vault/src/test.rs"), "utf8");
const cargo = readFileSync(join(root, "contracts/leash-vault/Cargo.toml"), "utf8");

const results = [];
const check = (id, status, detail) => results.push({ id, status, detail });

// Extract a function body by name (brace counting; good enough for this file).
function rawFnBody(name) {
  const m = lib.match(new RegExp(`(?:pub )?fn ${name}\\s*\\(`));
  if (!m) return null;
  let depth = 0, i = lib.indexOf("{", m.index);
  const from = i;
  for (; i < lib.length; i++) {
    if (lib[i] === "{") depth++;
    if (lib[i] === "}" && --depth === 0) return lib.slice(from, i + 1);
  }
  return null;
}

// Body plus recursive Self::helper(...) delegation (visited-set,
// depth-capped), so refactors that move auth/CEI logic into internal
// helpers (v5: set_policy -> set_policy_internal ->
// require_owner_or_admin -> require_owner_auth) don't false-FAIL.
function fnBody(name, seen = new Set(), depth = 0) {
  if (seen.has(name) || depth > 4) return "";
  seen.add(name);
  const body = rawFnBody(name);
  if (!body) return null;
  let expanded = body;
  for (const helper of body.matchAll(/Self::(\w+)\s*\(/g)) {
    expanded += "\n" + (fnBody(helper[1], seen, depth + 1) ?? "");
  }
  return expanded;
}

// --- Authorization surface -------------------------------------------------
for (const [fn, who] of [
  ["set_policy", "owner"], ["revoke", "owner"], ["withdraw", "owner"],
  ["pay", "agent"], ["deposit", "from"],
]) {
  const body = fnBody(fn) ?? "";
  const ok = who === "owner"
    ? body.includes("Self::owner(env.clone()).require_auth()")
    : body.includes(`${who}.require_auth()`);
  check(`auth:${fn}`, ok ? "PASS" : "FAIL",
    ok ? `${fn} requires ${who} auth` : `${fn} MISSING ${who} require_auth`);
}
check("auth:no-admin-setters",
  !/pub fn (set_owner|upgrade|set_token|pause|freeze|sweep|rescue)/.test(lib) ? "PASS" : "INFO",
  "no owner/token setter, upgrade, pause, or sweep function (immutable by design; also no recovery path)");

// --- Arithmetic / caps ------------------------------------------------------
check("arith:overflow-checks", /overflow-checks\s*=\s*true/.test(cargo) ? "PASS" : "FAIL",
  "release profile overflow-checks = true (overflow panics, never wraps)");
check("arith:checked-add", lib.includes("checked_add") ? "PASS" : "WARN",
  lib.includes("checked_add")
    ? "checked_add used"
    : "no checked_add: spent_today + amount can panic at extreme caps (daily_cap > i128::MAX/2); tx fails, funds safe");
check("caps:amount-positive",
  (lib.match(/amount <= 0/g) ?? []).length >= 3 ? "PASS" : "FAIL",
  `amount <= 0 rejected in ${(lib.match(/amount <= 0/g) ?? []).length} places (deposit/pay/withdraw)`);
check("caps:policy-shape",
  lib.includes("per_tx_cap > daily_cap") && lib.includes("expiry <= env.ledger().timestamp()") ? "PASS" : "FAIL",
  "set_policy rejects per_tx > daily, non-positive caps, past expiry");
check("caps:reset-on-replace", /spent_today: 0/.test(fnBody("set_policy") ?? "") ? "WARN" : "PASS",
  "set_policy resets spent_today and revoked on EVERY replacement (documented; daily-cap semantics footgun)");
check("caps:allowlist-bound", /allowlist\.len\(\)/.test(lib) ? "PASS" : "WARN",
  /allowlist\.len\(\)/.test(lib)
    ? "allowlist length bounded"
    : "allowlist length unbounded (rent + linear contains() scan; owner self-DoS / agent fee grief)");
check("caps:registry-bound", lib.includes("MAX_AGENTS: u32 = 64") ? "PASS" : "WARN",
  "agent registry capped at 64; slots are never freed (revoked/expired agents keep theirs)");

// --- CEI / external calls ---------------------------------------------------
const payRaw = rawFnBody("pay") ?? "";
const pay = fnBody("pay") ?? "";
const spentAt = payRaw.search(/spent_today \+=/);
const transferAt = payRaw.indexOf("token::Client");
// CEI holds if the counter update is inline before the transfer, or in
// a Self::helper called before the transfer, or the transfer itself is
// inside a helper called after the update.
let cei = spentAt >= 0 && (transferAt < 0 || transferAt > spentAt);
if (!cei) {
  for (const helper of payRaw.matchAll(/Self::(\w+)\s*\(/g)) {
    const hb = fnBody(helper[1]) ?? "";
    if (/spent_today \+=/.test(hb) && (transferAt < 0 || helper.index < transferAt)) cei = true;
    if (hb.includes("token::Client") && spentAt >= 0 && helper.index > spentAt) cei = true;
  }
}
check("cei:pay", cei ? "PASS" : "FAIL",
  "pay updates + stores spent_today before token transfer (checks-effects-interactions)");
check("cei:balance-check", pay.includes("InsufficientBalance") ? "PASS" : "WARN",
  "pay checks vault balance before transfer (typed error; transfer would fail anyway)");
check("ext:only-token-call",
  (lib.match(/token::Client::new/g) ?? []).length === 4 ? "PASS" : "INFO",
  `${(lib.match(/token::Client::new/g) ?? []).length} token client uses (balance/deposit/pay/withdraw); no other cross-contract calls`);
check("ext:no-unsafe", !/\bunsafe\b/.test(lib) ? "PASS" : "FAIL", "no unsafe code");

// --- Storage / TTL ----------------------------------------------------------
check("ttl:constants",
  lib.includes("TTL_THRESHOLD: u32 = 100_000") && lib.includes("TTL_EXTEND_TO: u32 = 500_000") ? "PASS" : "WARN",
  "TTL bump threshold 100k ledgers (~5.8d), extend to 500k (~29d at 5s ledgers)");
const ctor = fnBody("__constructor") ?? "";
check("ttl:constructor-bump", ctor.includes("extend_ttl") || ctor.includes("bump_instance") ? "PASS" : "WARN",
  ctor.includes("extend_ttl") || ctor.includes("bump_instance")
    ? "constructor bumps instance TTL"
    : "constructor does not bump TTL; idle-after-deploy vault archives sooner (restorable, rent charged)");
for (const fn of ["deposit", "set_policy", "revoke", "pay", "withdraw"]) {
  const body = fnBody(fn) ?? "";
  check(`ttl:${fn}`, body.includes("bump_instance") ? "PASS" : "WARN",
    `${fn} ${body.includes("bump_instance") ? "bumps" : "does NOT bump"} instance TTL`);
}

// --- Events / errors ---------------------------------------------------------
for (const ev of ["Deposit", "PolicySet", "Revoke", "Pay", "Withdraw"]) {
  check(`event:${ev}`, lib.includes(`struct ${ev}`) ? "PASS" : "FAIL", `${ev} event defined`);
}
check("event:policy-allowlist",
  /struct PolicySet \{[^}]*allowlist/s.test(lib) ? "PASS" : "WARN",
  "PolicySet event omits allowlist; indexers cannot rebuild policy from events alone");
check("error:dead-variants",
  lib.includes("AlreadyInitialized") && !lib.includes("Error::AlreadyInitialized") ? "WARN" : "PASS",
  "AlreadyInitialized/NotInitialized defined but unused; constructor/owner() panic with strings instead");

// --- Test assurance -----------------------------------------------------------
check("tests:count", "INFO", `${(test.match(/#\[test\]/g) ?? []).length} Rust unit tests in test.rs`);
check("tests:auth-mocked", test.includes("mock_all_auths") ? "WARN" : "PASS",
  test.includes("mock_all_auths")
    ? "ALL tests use mock_all_auths: no negative auth test (non-owner set_policy/withdraw, impersonated agent) exists"
    : "auth is exercised in tests");
check("tests:no-fuzz", /proptest|fuzz|arbitrary/.test(test + cargo) ? "PASS" : "WARN",
  "no proptest/fuzz harness in contract crate (see docs/fuzz/ for model properties + port spec)");

// --- Report -------------------------------------------------------------------
if (process.argv.includes("--json")) {
  console.log(JSON.stringify(results, null, 2));
} else {
  for (const r of results) console.log(`${r.status.padEnd(4)} ${r.id.padEnd(26)} ${r.detail}`);
  const n = (s) => results.filter((r) => r.status === s).length;
  console.log(`\n${results.length} checks: ${n("PASS")} pass, ${n("WARN")} warn, ${n("FAIL")} fail, ${n("INFO")} info`);
}
process.exit(results.some((r) => r.status === "FAIL") ? 1 : 0);
