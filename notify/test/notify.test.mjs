import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  createEvent, createWebhookDispatcher, verifySignature, webhookFromEnv,
  formatTelegramMessage, createTelegramSender, telegramFromEnv,
  createPoller,
} from "../index.mjs";

const AGENT = "G" + "A".repeat(55);
const MERCHANT = "G" + "B".repeat(55);
const VAULT = "C" + "D".repeat(55);
const spend = () => createEvent("spend", {
  vault: VAULT, agent: AGENT, merchant: MERCHANT,
  amountUsdc: "0.05", txHash: "ab".repeat(32) });

async function mockServer(handler) {
  const received = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => { received.push({ headers: req.headers, body }); handler(received.length, res); });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}/hook`, received,
    close: () => server.close() };
}

test("webhook: HMAC-signed delivery verified by receiver", async () => {
  const mock = await mockServer((_n, res) => { res.writeHead(200); res.end("ok"); });
  try {
    const d = createWebhookDispatcher({ url: mock.url, secret: "test-secret" });
    const event = spend();
    const result = await d.send(event);
    assert.deepEqual(result, { ok: true, status: 200, attempts: 1 });
    const { headers, body } = mock.received[0];
    assert.equal(headers["x-leash-event"], "spend");
    assert.equal(headers["x-leash-delivery"], event.id);
    assert.ok(verifySignature("test-secret", headers["x-leash-timestamp"], body,
      headers["x-leash-signature"]));
    assert.ok(!verifySignature("wrong", headers["x-leash-timestamp"], body,
      headers["x-leash-signature"]));
    assert.ok(!verifySignature("test-secret", headers["x-leash-timestamp"], body + "x",
      headers["x-leash-signature"]));
  } finally { mock.close(); }
});

test("webhook: retries 5xx with backoff, gives up after maxAttempts", async () => {
  const mock = await mockServer((_n, res) => { res.writeHead(503); res.end(); });
  const delays = [];
  try {
    const d = createWebhookDispatcher({ url: mock.url, secret: "s",
      maxAttempts: 3, baseDelayMs: 100, sleep: async (ms) => { delays.push(ms); } });
    const result = await d.send(spend());
    assert.equal(result.ok, false);
    assert.equal(result.attempts, 3);
    assert.equal(mock.received.length, 3);
    assert.deepEqual(delays, [100, 200]);
  } finally { mock.close(); }
});

test("webhook: 4xx not retried; unsigned refused; env names reported", async () => {
  const mock = await mockServer((_n, res) => { res.writeHead(400); res.end(); });
  try {
    const d = createWebhookDispatcher({ url: mock.url, secret: "s", sleep: async () => {} });
    const result = await d.send(spend());
    assert.deepEqual([result.ok, result.attempts], [false, 1]);
  } finally { mock.close(); }
  assert.throws(() => createWebhookDispatcher({ url: "https://e.test" }), /LEASH_WEBHOOK_SECRET/);
  assert.throws(() => webhookFromEnv({}), /LEASH_WEBHOOK_URL, LEASH_WEBHOOK_SECRET/);
});

test("telegram: formatter + sender via mock fetch, token never in errors", async () => {
  const event = spend();
  const text = formatTelegramMessage(event);
  assert.match(text, /Leash: agent GAAAAA…AAAA spent 0\.05 USDC/);
  assert.match(text, /stellar\.expert\/explorer\/testnet\/tx\//);
  let seenUrl, seenBody;
  const sender = createTelegramSender({ botToken: "TESTTOKEN", chatId: "42",
    fetchImpl: async (url, opts) => { seenUrl = url; seenBody = JSON.parse(opts.body);
      return { ok: true, status: 200 }; } });
  assert.deepEqual(await sender.send(event), { ok: true, status: 200 });
  assert.match(seenUrl, /api\.telegram\.org\/botTESTTOKEN\/sendMessage/);
  assert.equal(seenBody.chat_id, "42");
  const failing = createTelegramSender({ botToken: "TESTTOKEN", chatId: "42",
    fetchImpl: async () => { throw new Error("boom TESTTOKEN leaked"); } });
  await assert.rejects(failing.send(event), (err) => {
    assert.ok(!err.message.includes("TESTTOKEN"));
    return true;
  });
  assert.throws(() => telegramFromEnv({}),
    /LEASH_TELEGRAM_BOT_TOKEN, LEASH_TELEGRAM_CHAT_ID/);
});

const policy = (spent, revoked = false) => ({
  per_tx_cap: "1000000", daily_cap: "50000000", spent_today: String(spent),
  day_bucket: Math.floor(Date.now() / 1000 / 86_400),
  expiry: Math.floor(Date.now() / 1000) + 86_400, revoked, allowlist: [MERCHANT],
});
const payment = (hash) => ({ txHash: hash, agent: AGENT, merchant: MERCHANT,
  amountStroops: "500000", amountUsdc: "0.05", closedAt: "2026-12-13T00:00:00Z" });

test("poller: baseline, deduped spend, near-cap crossing, revoked", async () => {
  const states = [
    { vault: VAULT, agents: [{ address: AGENT, policy: policy(0) }], payments: [payment("old")] },
    { vault: VAULT, agents: [{ address: AGENT, policy: policy(41_000_000) }],
      payments: [payment("old"), payment("new1")] },
    { vault: VAULT, agents: [{ address: AGENT, policy: policy(42_000_000) }],
      payments: [payment("new1")] },
    { vault: VAULT, agents: [{ address: AGENT, policy: policy(42_000_000, true) }], payments: [] },
  ];
  let i = 0;
  const events = [];
  const poller = createPoller({ fetchState: async () => states[i++],
    onEvent: async (e) => events.push(e), nearCapThresholdPct: 80 });
  assert.deepEqual(await poller.pollOnce(), []);           // baseline
  const second = await poller.pollOnce();
  assert.deepEqual(second.map((e) => e.type), ["spend", "near-cap"]);
  assert.equal(second[0].txHash, "new1");
  assert.match(second[1].detail, /82%/);
  assert.deepEqual(await poller.pollOnce(), []);           // dedupe + no re-cross
  assert.deepEqual((await poller.pollOnce()).map((e) => e.type), ["revoked"]);
  assert.equal(events.length, 3);
});

test("poller: rejected/approval only from supplied feeds; emitInitial", async () => {
  const state = { vault: VAULT, agents: [], payments: [],
    rejectedPayments: [{ id: "r1", agent: AGENT, reason: "PerTxCapExceeded" }],
    pendingApprovals: [{ id: "a1", agent: AGENT, detail: "large payment" }] };
  const events = [];
  const poller = createPoller({ fetchState: async () => state,
    onEvent: async (e) => events.push(e), emitInitial: true });
  await poller.pollOnce();
  await poller.pollOnce(); // deduped
  assert.deepEqual(events.map((e) => e.type), ["rejected", "approval-needed"]);
  assert.equal(events[0].reason, "PerTxCapExceeded");
});

test("createEvent rejects unknown types", () => {
  assert.throws(() => createEvent("moon"), /Unknown event type/);
});
