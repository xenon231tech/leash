// Telegram-ready notification formatter + sender.
//
// The bot token and chat id are ALWAYS user-supplied via env
// (LEASH_TELEGRAM_BOT_TOKEN / LEASH_TELEGRAM_CHAT_ID). Nothing here
// contains a real token, and tests inject a mock fetch — this module
// only reaches api.telegram.org when a user configures their own bot
// and calls send() themselves. The token is never logged or included
// in error messages.
import { summarizeEvent, short } from "./events.mjs";

const ICONS = {
  spend: "💸", rejected: "⛔", "near-cap": "⚠️",
  revoked: "🛑", "approval-needed": "✋",
};

/** Plain-text Telegram message (no parse_mode, so nothing to escape). */
export function formatTelegramMessage(event) {
  const lines = [`${ICONS[event.type] ?? "🔔"} Leash: ${summarizeEvent(event)}`];
  if (event.agent) lines.push(`Agent: ${event.agent}`);
  if (event.merchant) lines.push(`Merchant: ${event.merchant}`);
  if (event.amountUsdc != null) lines.push(`Amount: ${event.amountUsdc} USDC (testnet)`);
  if (event.reason && event.type !== "rejected") lines.push(`Reason: ${event.reason}`);
  if (event.txHash)
    lines.push(`Tx: https://stellar.expert/explorer/testnet/tx/${event.txHash}`);
  lines.push(`Vault: ${event.vault ? short(event.vault) : "—"} · ${event.occurredAt}`);
  return lines.join("\n");
}

export function createTelegramSender({ botToken, chatId, fetchImpl = globalThis.fetch } = {}) {
  if (!botToken)
    throw new Error("Telegram sender: bot token is required (env LEASH_TELEGRAM_BOT_TOKEN). Create your own bot with @BotFather.");
  if (!chatId)
    throw new Error("Telegram sender: chat id is required (env LEASH_TELEGRAM_CHAT_ID).");
  async function send(event) {
    let res;
    try {
      res = await fetchImpl(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text: formatTelegramMessage(event) }),
      });
    } catch (err) {
      // Never echo the request URL: it contains the bot token.
      throw new Error(`Telegram send failed (network): ${String(err.message ?? err).replaceAll(botToken, "<redacted>")}`);
    }
    if (!res.ok)
      throw new Error(`Telegram send failed: HTTP ${res.status}. Check the bot token and chat id env vars.`);
    return { ok: true, status: res.status };
  }
  return { send };
}

/** Sender from env: LEASH_TELEGRAM_BOT_TOKEN + LEASH_TELEGRAM_CHAT_ID. */
export function telegramFromEnv(env = process.env, overrides = {}) {
  const missing = ["LEASH_TELEGRAM_BOT_TOKEN", "LEASH_TELEGRAM_CHAT_ID"]
    .filter((name) => !env?.[name]);
  if (missing.length)
    throw new Error(`Missing env var(s): ${missing.join(", ")}. Set them (your own bot) to enable Telegram notifications.`);
  return createTelegramSender({
    botToken: env.LEASH_TELEGRAM_BOT_TOKEN,
    chatId: env.LEASH_TELEGRAM_CHAT_ID,
    ...overrides,
  });
}
