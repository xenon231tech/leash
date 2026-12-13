# Leash notifications

Watch a Leash vault and get told when something happens: an agent
spends, is rejected, nears its daily cap, gets revoked, or needs the
owner's approval. Delivery is by signed webhook and/or Telegram.
Testnet only.

## Events

| Type | Source |
| --- | --- |
| `spend` | On-chain `pay` events (bounded RPC window, ~12h) |
| `near-cap` | Agent crosses a threshold (default 80%) of its daily cap |
| `revoked` | Agent policy transitions to revoked |
| `rejected` | Only when the state source supplies `rejectedPayments` — rejections are not on-chain events |
| `approval-needed` | Only when the state source supplies `pendingApprovals` |

The poller dedupes by tx hash/agent/merchant and baselines on its
first poll, so starting it does not replay history (pass
`emitInitial: true` to change that).

## Webhook

Set `LEASH_WEBHOOK_URL` and `LEASH_WEBHOOK_SECRET`. Each delivery is
a JSON POST with `x-leash-event`, `x-leash-delivery` (dedupe id),
`x-leash-timestamp`, and `x-leash-signature: sha256=<HMAC of
"<timestamp>.<body>">`. Retries: network errors, 429, and 5xx, with
exponential backoff (4 attempts by default); other 4xx are not
retried. Verify on the receiving side with `verifySignature()` and
reject stale timestamps.

## Telegram

Bring your own bot: create one with @BotFather, then set
`LEASH_TELEGRAM_BOT_TOKEN` and `LEASH_TELEGRAM_CHAT_ID`. No token is
bundled and nothing is sent until you configure yours. The token is
never logged.

## Example

```js
import { createPoller, stateFetcherFromUrl, webhookFromEnv, telegramFromEnv }
  from "./notify/index.mjs";

const webhook = webhookFromEnv();          // throws naming missing vars
const telegram = telegramFromEnv();
const poller = createPoller({
  fetchState: stateFetcherFromUrl("https://…/api/state"),
  // or stateFetcherFromClient(clientFromConfig()) for direct RPC reads
  nearCapThresholdPct: 80,
  onEvent: async (event) => {
    await webhook.send(event);
    await telegram.send(event);
  },
});
const stop = poller.start(30_000, (err) => console.error(err.message));
```

Tests (mock HTTP server + mock fetch, no real sends):
`node --test "notify/test/*.test.mjs"`
