import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as StellarSdk from "@stellar/stellar-sdk";
import {
  LeashClient, parseAmountToStroops, formatStroops, policyView,
  paymentsToCsv, csvEscape, loadDeploymentConfig, normalizeDeployment,
  parseContractError, validatePolicyInput,
} from "../src/index.js";

const kp = (seed) => StellarSdk.Keypair.fromRawEd25519Seed(Buffer.alloc(32, seed));
const OWNER = kp(1).publicKey();
const AGENT = kp(2).publicKey();
const MERCHANT = kp(3).publicKey();
const VAULT = StellarSdk.StrKey.encodeContract(Buffer.alloc(32, 9));
const todayBucket = Math.floor(Date.now() / 1000 / 86_400);
const rawPolicy = {
  per_tx_cap: 1_000_000n, daily_cap: 50_000_000n, spent_today: 4_000_000n,
  day_bucket: todayBucket, expiry: Math.floor(Date.now() / 1000) + 86_400,
  revoked: false, allowlist: [MERCHANT],
};

function mockRpc() {
  return {
    async getAccount(address) { return new StellarSdk.Account(address, "100"); },
    async getLatestLedger() { return { sequence: 12345 }; },
    async simulateTransaction(tx) {
      const fn = tx.operations[0].func.value.functionName.toString();
      const retval = {
        balance: StellarSdk.nativeToScVal(25_000_000n, { type: "i128" }),
        owner: StellarSdk.Address.fromString(OWNER).toScVal(),
        get_all_policies: StellarSdk.nativeToScVal([[AGENT, rawPolicy]]),
        get_policy: StellarSdk.nativeToScVal(rawPolicy),
      }[fn];
      return { result: { retval } };
    },
    async getEvents(req) {
      if (req.cursor) return { cursor: req.cursor, events: [] };
      return { cursor: "c1", events: [{
        txHash: "ab".repeat(32), ledger: 12344,
        ledgerClosedAt: "2026-12-13T00:00:00Z",
        topic: [StellarSdk.xdr.ScVal.scvSymbol("pay"),
          StellarSdk.Address.fromString(AGENT).toScVal(),
          StellarSdk.Address.fromString(MERCHANT).toScVal()],
        value: StellarSdk.nativeToScVal(500_000n, { type: "i128" }),
      }] };
    },
  };
}
const client = () => new LeashClient({
  vaultId: VAULT, sourceAddress: OWNER, rpcImpl: mockRpc(), stellarSdk: StellarSdk,
});

test("amounts parse and format, junk rejected", () => {
  assert.equal(parseAmountToStroops("0.10"), 1_000_000n);
  assert.equal(parseAmountToStroops("0,10"), 1_000_000n);
  assert.equal(parseAmountToStroops("1,000.50"), 10_005_000_000n);
  assert.equal(formatStroops(500_000n), "0.05");
  assert.equal(formatStroops(50_000_000n), "5");
  for (const bad of ["", "0", "-1", "abc", "0.12345678", "1,2,3"])
    assert.throws(() => parseAmountToStroops(bad), /Amount/);
});

test("policyView: effective spend, remaining, status, day rollover", () => {
  const v = policyView(rawPolicy);
  assert.equal(v.perTxCapUsdc, "0.1");
  assert.equal(v.spentTodayUsdc, "0.4");
  assert.equal(v.remainingTodayUsdc, "4.6");
  assert.equal(v.dailyUsedPct, 8);
  assert.equal(v.status, "active");
  const stale = policyView({ ...rawPolicy, day_bucket: todayBucket - 1 });
  assert.equal(stale.spentTodayUsdc, "0");
  assert.equal(policyView({ ...rawPolicy, revoked: true }).status, "revoked");
  assert.equal(policyView(null), null);
});

test("validatePolicyInput rejects per-tx > daily and empty allowlist", () => {
  assert.throws(() => validatePolicyInput({
    agent: AGENT, perTxCap: "2", dailyCap: "1", allowlist: [MERCHANT],
  }), /cannot be higher/);
  assert.throws(() => validatePolicyInput({
    agent: AGENT, perTxCap: "0.1", dailyCap: "1", allowlist: [],
  }), /allowlist is empty/);
  const ok = validatePolicyInput({
    agent: AGENT, perTxCap: "0.1", dailyCap: "5", expiryDays: 30, allowlist: MERCHANT,
  });
  assert.equal(ok.perTxCapStroops, 1_000_000n);
  assert.deepEqual(ok.allowlist, [MERCHANT]);
});

test("config: config/deployment.json wins over deployment.json, mainnet refused", () => {
  const root = mkdtempSync(join(tmpdir(), "leash-sdk-"));
  mkdirSync(join(root, "config"));
  writeFileSync(join(root, "deployment.json"), JSON.stringify({
    network: "stellar:testnet", vaultContractId: VAULT, owner: OWNER, version: 2 }));
  const otherVault = StellarSdk.StrKey.encodeContract(Buffer.alloc(32, 7));
  writeFileSync(join(root, "config", "deployment.json"), JSON.stringify({
    network: "stellar:testnet", vaultContractId: otherVault, owner: OWNER, version: 3 }));
  const cfg = loadDeploymentConfig({ root, env: {} });
  assert.equal(cfg.vaultId, otherVault);
  assert.equal(cfg.version, 3);
  assert.throws(() => normalizeDeployment({
    network: "stellar:pubnet", vaultContractId: VAULT }), /testnet-only/);
  assert.throws(() => loadDeploymentConfig({ root: join(root, "nope"), env: {} }),
    /No deployment config/);
});

test("getState / getPolicy / getPayments over mock RPC", async () => {
  const c = client();
  const state = await c.getState();
  assert.equal(state.balanceUsdc, "2.5");
  assert.equal(state.owner, OWNER);
  assert.equal(state.agents[0].address, AGENT);
  assert.equal(state.agents[0].policy.status, "active");
  assert.equal((await c.getPolicy(AGENT)).dailyCapUsdc, "5");
  const payments = await c.getPayments(10);
  assert.equal(payments.length, 1);
  assert.equal(payments[0].agent, AGENT);
  assert.equal(payments[0].amountUsdc, "0.05");
  assert.match(payments[0].explorer, /stellar\.expert\/explorer\/testnet\/tx\//);
});

test("getState via /api/state shape (stateUrl)", async () => {
  const body = {
    network: "stellar:testnet", vault: VAULT, owner: OWNER,
    balanceStroops: "25000000", balanceUsdc: "2.5",
    agents: [{ address: AGENT, policy: { ...rawPolicy,
      per_tx_cap: "1000000", daily_cap: "50000000", spent_today: "4000000" } }],
    payments: [{ txHash: "cd".repeat(32), agent: AGENT, merchant: MERCHANT,
      amountStroops: "500000", amountUsdc: "0.05", ledger: 1, closedAt: "x", explorer: "y" }],
  };
  const c = new LeashClient({ vaultId: VAULT, stateUrl: "https://example.test/api/state",
    fetchImpl: async () => ({ ok: true, json: async () => body }) });
  const state = await c.getState();
  assert.equal(state.agents[0].policy.remainingTodayUsdc, "4.6");
  assert.equal((await c.getPayments(5)).length, 1);
  assert.equal((await c.getPolicy(AGENT)).perTxCapUsdc, "0.1");
  assert.equal(await c.getPolicy(MERCHANT), null);
});

test("tx builders produce unsigned XDR for the right method", async () => {
  const c = client();
  const cases = [
    [await c.buildPayTx({ agent: AGENT, merchant: MERCHANT, amountUsdc: "0.05" }), "pay"],
    [await c.buildSetPolicyTx({ owner: OWNER, agent: AGENT, perTxCap: "0.10",
      dailyCap: "5", expiryDays: 30, allowlist: [MERCHANT] }), "set_policy"],
    [await c.buildRevokeTx({ owner: OWNER, agent: AGENT }), "revoke"],
    [await c.buildDepositTx({ from: OWNER, amountUsdc: "1" }), "deposit"],
    [await c.buildWithdrawTx({ owner: OWNER, to: OWNER, amountUsdc: "1" }), "withdraw"],
  ];
  for (const [built, method] of cases) {
    assert.equal(built.method, method);
    const tx = StellarSdk.TransactionBuilder.fromXDR(built.xdr, StellarSdk.Networks.TESTNET);
    assert.equal(tx.operations[0].func.value.functionName.toString(), method);
    assert.equal(tx.signatures.length, 0, "builder must not sign");
    assert.ok(built.summary.length > 0);
  }
  await assert.rejects(c.buildPayTx({ agent: AGENT, merchant: MERCHANT, amountUsdc: "0" }),
    /more than zero/);
});

test("submitWithSigner: simulation rejection surfaces contract error, nothing sent", async () => {
  const rpc = mockRpc();
  rpc.prepareTransaction = async () => { throw new Error("HostError: Error(Contract, #7)"); };
  let sent = false;
  rpc.sendTransaction = async () => { sent = true; };
  const c = new LeashClient({ vaultId: VAULT, sourceAddress: OWNER,
    rpcImpl: rpc, stellarSdk: StellarSdk });
  const built = await c.buildPayTx({ agent: AGENT, merchant: MERCHANT, amountUsdc: "9" });
  await assert.rejects(c.submitWithSigner(built, async (x) => x), (err) => {
    assert.equal(err.contractError.name, "PerTxCapExceeded");
    assert.equal(err.simulationOnly, true);
    return true;
  });
  assert.equal(sent, false);
});

test("CSV: header, quoting, CRLF, derived amount", () => {
  assert.equal(csvEscape('a,"b"\nc'), '"a,""b""\nc"');
  const csv = paymentsToCsv([{
    txHash: "ab", closedAt: "2026-12-13", ledger: 5, agent: AGENT,
    merchant: 'M,"x"', amountStroops: "500000", explorer: "https://e.test",
  }]);
  const lines = csv.split("\r\n");
  assert.equal(lines[0],
    "tx_hash,closed_at,ledger,agent,merchant,amount_stroops,amount_usdc,explorer");
  assert.ok(lines[1].includes('"M,""x"""'));
  assert.ok(lines[1].includes(",0.05,"));
  assert.equal(paymentsToCsv([]).trim().split("\r\n").length, 1);
});

test("parseContractError maps codes", () => {
  assert.deepEqual(parseContractError("Error(Contract, #5)"), { code: 5, name: "Revoked" });
  assert.equal(parseContractError("nope"), null);
});
