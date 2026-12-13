// HMAC-signed webhook dispatcher with bounded retry/backoff.
//
// Each delivery POSTs the JSON event with headers:
//   x-leash-event:     event type (spend, rejected, …)
//   x-leash-delivery:  event id (dedupe key for receivers)
//   x-leash-timestamp: unix seconds at signing time
//   x-leash-signature: sha256=<hex HMAC of "<timestamp>.<body>">
//
// Receivers should verify the signature with verifySignature() and
// reject stale timestamps. The signing secret comes from the caller
// (env var LEASH_WEBHOOK_SECRET by convention) and is never logged.
import { createHmac, timingSafeEqual } from "node:crypto";
import { validateEvent } from "./events.mjs";

export function signPayload(secret, timestamp, body) {
  return "sha256=" + createHmac("sha256", secret)
    .update(`${timestamp}.${body}`).digest("hex");
}

/** Constant-time signature check for receivers. */
export function verifySignature(secret, timestamp, body, signature) {
  if (!secret || !timestamp || !signature) return false;
  const expected = Buffer.from(signPayload(secret, timestamp, body));
  const given = Buffer.from(String(signature));
  return expected.length === given.length && timingSafeEqual(expected, given);
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * createWebhookDispatcher({ url, secret, fetchImpl, sleep, maxAttempts,
 *   baseDelayMs, now }) -> { send(event) }
 * send resolves { ok, status, attempts } and never throws for HTTP or
 * network failures after retries; it throws only on invalid config /
 * event. Retries on network errors, 429, and 5xx with exponential
 * backoff (baseDelayMs * 2^n). Other 4xx are not retried — the
 * receiver is telling us the request itself is wrong.
 */
export function createWebhookDispatcher({
  url, secret, fetchImpl = globalThis.fetch, sleep = defaultSleep,
  maxAttempts = 4, baseDelayMs = 500, now = () => Date.now(),
} = {}) {
  if (!url) throw new Error("Webhook dispatcher: url is required (env LEASH_WEBHOOK_URL).");
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error(`Webhook dispatcher: "${url}" is not a valid URL.`); }
  if (!["https:", "http:"].includes(parsed.protocol))
    throw new Error("Webhook dispatcher: url must be http(s).");
  if (!secret)
    throw new Error("Webhook dispatcher: secret is required (env LEASH_WEBHOOK_SECRET). Refusing to send unsigned webhooks.");

  async function send(event) {
    validateEvent(event);
    const body = JSON.stringify(event);
    let lastStatus = null;
    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const timestamp = String(Math.floor(now() / 1000));
      try {
        const res = await fetchImpl(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-leash-event": event.type,
            "x-leash-delivery": event.id,
            "x-leash-timestamp": timestamp,
            "x-leash-signature": signPayload(secret, timestamp, body),
          },
          body,
        });
        lastStatus = res.status;
        if (res.ok) return { ok: true, status: res.status, attempts: attempt };
        if (res.status !== 429 && res.status < 500)
          return { ok: false, status: res.status, attempts: attempt };
      } catch (err) {
        lastError = err;
        lastStatus = null;
      }
      if (attempt < maxAttempts) await sleep(baseDelayMs * 2 ** (attempt - 1));
    }
    return { ok: false, status: lastStatus, attempts: maxAttempts,
      error: lastError ? String(lastError.message ?? lastError) : undefined };
  }

  return { send };
}

/** Dispatcher from env: LEASH_WEBHOOK_URL + LEASH_WEBHOOK_SECRET. */
export function webhookFromEnv(env = process.env, overrides = {}) {
  const missing = ["LEASH_WEBHOOK_URL", "LEASH_WEBHOOK_SECRET"]
    .filter((name) => !env?.[name]);
  if (missing.length)
    throw new Error(`Missing env var(s): ${missing.join(", ")}. Set them to enable webhook notifications.`);
  return createWebhookDispatcher({
    url: env.LEASH_WEBHOOK_URL, secret: env.LEASH_WEBHOOK_SECRET, ...overrides,
  });
}
