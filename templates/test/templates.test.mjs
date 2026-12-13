import { test } from "node:test";
import assert from "node:assert/strict";
import * as StellarSdk from "@stellar/stellar-sdk";
import { listTemplates, loadTemplate, validateTemplate, templateToPolicyParams }
  from "../index.mjs";

const AGENT = StellarSdk.Keypair.fromRawEd25519Seed(Buffer.alloc(32, 2)).publicKey();
const MERCHANT = StellarSdk.Keypair.fromRawEd25519Seed(Buffer.alloc(32, 3)).publicKey();

test("bundled templates: agent + human allowance, all valid", () => {
  const all = listTemplates();
  assert.deepEqual(all.map((t) => t.id),
    ["content", "employee-expenses", "kids-weekly", "research", "trading"]);
  assert.equal(loadTemplate("kids-weekly").audience, "human");
  assert.equal(loadTemplate("employee-expenses").audience, "human");
  assert.match(loadTemplate("kids-weekly").notes.join(" "), /no interest\/yield is promised/);
  for (const t of all) {
    assert.ok(t.description.length > 40, `${t.id} needs a clear description`);
    assert.ok(t.notes.length >= 2);
  }
  assert.match(loadTemplate("trading").useCase, /not trading advice/);
  assert.throws(() => loadTemplate("nope"), /Unknown template/);
});

test("validateTemplate rejects bad presets clearly", () => {
  const good = loadTemplate("research");
  assert.throws(() => validateTemplate({ ...good, perTxCapUsdc: "99" }), /cannot exceed/);
  assert.throws(() => validateTemplate({ ...good, expiryDays: 0 }), /expiryDays/);
  assert.throws(() => validateTemplate({ ...good, allowlistMode: "any" }), /allowlistMode/);
  assert.throws(() => validateTemplate({ ...good, risk: "yolo" }), /risk/);
  assert.throws(() => validateTemplate({ ...good, notes: [] }), /notes/);
  assert.throws(() => validateTemplate({ ...good, dailyCapUsdc: "abc" }), /dailyCapUsdc/);
});

test("templateToPolicyParams: stroops, expiry, owner-supplied allowlist", () => {
  const nowMs = 1_700_000_000_000;
  const p = templateToPolicyParams(loadTemplate("research"), {
    agent: AGENT, allowlist: [MERCHANT], nowMs });
  assert.equal(p.perTxCap, "0.1");
  assert.equal(p.dailyCap, "5");
  assert.equal(p.perTxCapStroops, "1000000");
  assert.equal(p.expirySecs, Math.floor(nowMs / 1000) + 30 * 86_400);
  assert.equal(p.nearCapThresholdPct, 80);
  assert.throws(() => templateToPolicyParams(loadTemplate("research"),
    { agent: AGENT, allowlist: [] }), /never names merchants/);
  assert.throws(() => templateToPolicyParams(loadTemplate("research"),
    { agent: "nope", allowlist: [MERCHANT] }), /Agent address/);
});
