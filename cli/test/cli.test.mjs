import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run, parseArgs } from "../lib/cli.mjs";
import { policyView } from "../../sdk/src/index.js";

const AGENT = "G" + "A".repeat(55);
const MERCHANT = "G" + "B".repeat(55);
const policy = policyView({
  per_tx_cap: "1000000", daily_cap: "50000000", spent_today: "4000000",
  day_bucket: Math.floor(Date.now() / 1000 / 86_400),
  expiry: Math.floor(Date.now() / 1000) + 86_400, revoked: false,
  allowlist: [MERCHANT],
});
const payments = [{
  txHash: "ab".repeat(32), closedAt: "2026-12-13T00:00:00Z", ledger: 9,
  agent: AGENT, merchant: MERCHANT, amountStroops: "500000",
  amountUsdc: "0.05", explorer: "https://stellar.expert/explorer/testnet/tx/ab",
}];
const mockClient = () => ({
  async getState() {
    return { vault: "C" + "D".repeat(55), owner: "G" + "E".repeat(55),
      balanceUsdc: "2.5", agentCount: 1, latestLedger: 123,
      agents: [{ address: AGENT, policy }] };
  },
  async getPolicy(agent) { return agent === AGENT ? policy : null; },
  async getPayments() { return payments; },
  async getV5State() { return { topup: null, team: null, refunds: null, available: false }; },
  async getRefundRequests() { return null; },
  async getMerchantReputation(merchant, { minScore } = {}) {
    return { merchant, score: 40, band: "poor", belowMin: minScore != null && 40 < minScore,
      warning: "Low reputation score (40/100) — review before paying." };
  },
});

async function invoke(argv) {
  let out = "", err = "";
  const code = await run(argv, {
    stdout: (s) => { out += s; }, stderr: (s) => { err += s; },
    env: {}, clientFactory: mockClient,
  });
  return { code, out, err };
}

test("help and unknown command", async () => {
  const help = await invoke(["help"]);
  assert.equal(help.code, 0);
  assert.match(help.out, /leash status/);
  assert.match(help.out, /never asks for or handles a secret key/);
  const bad = await invoke(["moon"]);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /Unknown command/);
  assert.throws(() => parseArgs(["status", "--nope"]), /Unknown option/);
});

test("status / policy / spend human + json output", async () => {
  const status = await invoke(["status"]);
  assert.equal(status.code, 0);
  assert.match(status.out, /Balance: 2\.5 USDC/);
  assert.match(status.out, /Spent today:\s+0\.4 USDC \(8%\)/);
  const statusJson = await invoke(["status", "--json"]);
  assert.equal(JSON.parse(statusJson.out).balanceUsdc, "2.5");
  const pol = await invoke(["policy", AGENT]);
  assert.match(pol.out, /Per-tx cap:\s+0\.1 USDC/);
  const missing = await invoke(["policy", MERCHANT]);
  assert.equal(missing.code, 1);
  assert.match(missing.out, /No policy/);
  const spend = await invoke(["spend", "--limit", "5"]);
  assert.match(spend.out, /0\.05 USDC/);
  await invoke(["spend", "--limit", "0"]).then(({ code, err }) => {
    assert.equal(code, 1); assert.match(err, /--limit/);
  });
});

test("templates list + single + unknown", async () => {
  const all = await invoke(["templates"]);
  assert.match(all.out, /research — Research agent/);
  assert.match(all.out, /trading — Trading-data agent/);
  const one = await invoke(["templates", "content", "--json"]);
  assert.equal(JSON.parse(one.out).id, "content");
  const bad = await invoke(["templates", "nope"]);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /Unknown template/);
});

test("csv to stdout and to file, proper header/quoting", async () => {
  const csv = await invoke(["csv"]);
  assert.equal(csv.code, 0);
  assert.ok(csv.out.startsWith("tx_hash,closed_at,ledger,agent,merchant,"));
  assert.ok(csv.out.includes(",0.05,"));
  const out = join(mkdtempSync(join(tmpdir(), "leash-cli-")), "payments.csv");
  const written = await invoke(["csv", "--out", out]);
  assert.match(written.out, /Wrote 1 payment\(s\)/);
  assert.equal(readFileSync(out, "utf8"), csv.out);
});

test("v5 / reputation / refunds degrade honestly", async () => {
  const v5 = await invoke(["v5"]);
  assert.equal(v5.code, 0);
  assert.match(v5.out, /No v5 state readable/);
  const rep = await invoke(["reputation", MERCHANT]);
  assert.match(rep.out, /40\/100 \(poor\)/);
  assert.match(rep.out, /Warning:/);
  const below = await invoke(["reputation", MERCHANT, "--min", "50"]);
  assert.equal(below.code, 1);
  const refunds = await invoke(["refunds"]);
  assert.match(refunds.out, /No refund requests readable/);
});

test("report csv/json + simulate what-if over recent payments", async () => {
  const csv = await invoke(["report"]);
  assert.equal(csv.code, 0);
  assert.ok(csv.out.startsWith("date,month,agent,merchant,"));
  assert.ok(csv.out.includes("TOTAL,,,,,500000,0.05"));
  const json = await invoke(["report", "--format", "json", "--year", "2026"]);
  assert.equal(JSON.parse(json.out).grandTotalUsdc, "0.05");
  const badFormat = await invoke(["report", "--format", "xml"]);
  assert.equal(badFormat.code, 1);
  const sim = await invoke(["simulate", "--per-tx", "0.10", "--daily", "0.25",
    "--allowlist", MERCHANT]);
  assert.equal(sim.code, 0);
  assert.match(sim.out, /OK\s+0\.05 USDC/);
  assert.match(sim.out, /nothing was sent on-chain/);
  const simJson = await invoke(["simulate", "--per-tx", "0.01", "--daily", "0.25",
    "--allowlist", MERCHANT, "--json"]);
  assert.equal(JSON.parse(simJson.out).results[0].reason, "PerTxCapExceeded");
  const missing = await invoke(["simulate", "--per-tx", "0.10"]);
  assert.equal(missing.code, 1);
});

test("templates include human allowance presets", async () => {
  const all = await invoke(["templates"]);
  assert.match(all.out, /kids-weekly — Kids weekly allowance/);
  assert.match(all.out, /employee-expenses — Employee expenses/);
});
