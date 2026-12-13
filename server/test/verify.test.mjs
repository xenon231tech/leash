import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as StellarSdk from "@stellar/stellar-sdk";
import { createVerifier } from "../verify.mjs";
import { ReplayStore } from "../replay-store.mjs";

const VAULT = "CCS7PRHWIE3DZEV5YA352AUQITRUTF2DBDG776FJX7MOISPDOX7Q7Z7D"; // vault v2 (multi-agent)
const AGENT = "GDG74QDZXYPBAT67YBKK7VDHYGTEZBSIWDWKWZKTLFT4OZ6G76YBTU2M";
const AGENT_B = "GCLTJ6C67SGSCJGQZRTYL2MJG4Z7ZDG3JJZCA734QJVQAXPUWXTATG3L";
const MERCHANT = "GC5V3LZ2OM4SMLSOPTAQZEOELLB5R4KGR5PUEZ5UUHG43J6XGCE7TYWD";
const STRANGER = "GDOEW2OAKV7O5ROZJ3AOCA3W7XJJ3FKBI2BXI57L2UCLHJEKHDAKNEKV";
const PRICE = 500_000n; // 0.05 USDC
const HASH = "a".repeat(64);
const NOW = 1_800_000_000_000;

function payEvent({ contract = VAULT, agent = AGENT, merchant = MERCHANT, amount = PRICE } = {}) {
  return {
    contractId: { value: StellarSdk.StrKey.decodeContract(contract) },
    body: {
      v0: {
        topics: [
          StellarSdk.xdr.ScVal.scvSymbol("pay"),
          StellarSdk.Address.fromString(agent).toScVal(),
          StellarSdk.Address.fromString(merchant).toScVal(),
        ],
        data: StellarSdk.nativeToScVal(amount, { type: "i128" }),
      },
    },
  };
}
function fakeRpc(tx) {
  return { getTransaction: async () => tx };
}
function successTx(events, createdAt = NOW / 1000 - 30) {
  return { status: "SUCCESS", createdAt, events: { contractEventsXdr: [events] } };
}
function verifier(tx, store = new ReplayStore(null), opts = {}) {
  return createVerifier({
    rpc: fakeRpc(tx), vault: VAULT, merchant: MERCHANT,
    priceStroops: PRICE, replayStore: store, maxAgeSecs: 600, now: () => NOW,
    ...opts,
  });
}

test("accepts exact vault payment, then rejects replay", async () => {
  const verify = verifier(successTx([payEvent()]));
  const first = await verify(HASH);
  assert.equal(first.ok, true);
  assert.equal(first.agent, AGENT);
  assert.equal(first.amount, PRICE.toString());
  const second = await verify(HASH);
  assert.deepEqual(second, { ok: false, reason: "tx already redeemed" });
});

test("rejects bogus / malformed / unknown hash", async () => {
  assert.equal((await verifier(successTx([payEvent()]))("xyz")).reason, "malformed tx hash");
  assert.equal((await verifier({ status: "NOT_FOUND" })(HASH)).reason, "tx not found");
  assert.equal((await verifier({ status: "FAILED", createdAt: NOW / 1000 })(HASH)).reason, "tx status FAILED");
});

test("rejects wrong amount (under and over)", async () => {
  for (const amount of [PRICE - 1n, PRICE + 1n]) {
    const res = await verifier(successTx([payEvent({ amount })]))(HASH);
    assert.deepEqual(res, { ok: false, reason: "amount does not equal price" });
  }
});

test("rejects wrong merchant and wrong vault", async () => {
  assert.equal(
    (await verifier(successTx([payEvent({ merchant: STRANGER })]))(HASH)).reason,
    "wrong merchant",
  );
  const otherVault = StellarSdk.StrKey.encodeContract(Buffer.alloc(32, 7));
  assert.equal(
    (await verifier(successTx([payEvent({ contract: otherVault })]))(HASH)).reason,
    "no vault pay event in tx",
  );
});

test("rejects expired proof", async () => {
  const stale = successTx([payEvent()], NOW / 1000 - 601);
  assert.equal((await verifier(stale)(HASH)).reason, "payment proof expired");
});

test("replay store persists across instances (restart)", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "leash-replay-")), "redeemed.json");
  const verify1 = verifier(successTx([payEvent()]), new ReplayStore(file));
  assert.equal((await verify1(HASH)).ok, true);
  // Simulate restart: brand-new store + verifier over the same file.
  const verify2 = verifier(successTx([payEvent()]), new ReplayStore(file));
  assert.deepEqual(await verify2(HASH), { ok: false, reason: "tx already redeemed" });
});

test("multi-agent: second agent of same vault accepted and identified", async () => {
  const verify = verifier(successTx([payEvent({ agent: AGENT_B })]));
  const res = await verify(HASH);
  assert.equal(res.ok, true);
  assert.equal(res.agent, AGENT_B);
});

test("allowedAgents: unlisted agent rejected (proof not burned), listed accepted", async () => {
  const store = new ReplayStore(null);
  const strict = verifier(successTx([payEvent({ agent: AGENT_B })]), store, {
    allowedAgents: [AGENT],
  });
  assert.deepEqual(await strict(HASH), {
    ok: false,
    reason: "agent not accepted by merchant",
  });
  // Rejection must not mark the hash redeemed.
  assert.equal(store.has(HASH), false);
  const listed = verifier(successTx([payEvent({ agent: AGENT_B })]), store, {
    allowedAgents: [AGENT, AGENT_B],
  });
  const res = await listed(HASH);
  assert.equal(res.ok, true);
  assert.equal(res.agent, AGENT_B);
  // And now it is burned for everyone.
  assert.deepEqual(await listed(HASH), { ok: false, reason: "tx already redeemed" });
});
