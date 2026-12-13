// Leash notification events: one shape for webhooks and Telegram.
//
// Event types:
//   spend            an agent paid a merchant (on-chain pay event)
//   rejected         a payment attempt was rejected (reported by a
//                    merchant/server feed — rejections are NOT on-chain
//                    events, so the poller only emits these when the
//                    state source supplies them)
//   near-cap         an agent crossed its near-cap threshold of the
//                    daily cap
//   revoked          an agent's policy became revoked
//   approval-needed  something is waiting on the owner (supplied by
//                    the state source as pendingApprovals)
import { randomUUID } from "node:crypto";

export const EVENT_TYPES = [
  "spend", "rejected", "near-cap", "revoked", "approval-needed",
];

export function createEvent(type, fields = {}) {
  if (!EVENT_TYPES.includes(type))
    throw new Error(`Unknown event type "${type}". Expected one of: ${EVENT_TYPES.join(", ")}.`);
  return {
    id: fields.id ?? randomUUID(),
    type,
    vault: fields.vault ?? null,
    agent: fields.agent ?? null,
    merchant: fields.merchant ?? null,
    amountUsdc: fields.amountUsdc ?? null,
    amountStroops: fields.amountStroops ?? null,
    txHash: fields.txHash ?? null,
    reason: fields.reason ?? null,
    detail: fields.detail ?? null,
    occurredAt: fields.occurredAt ?? new Date().toISOString(),
    data: fields.data ?? {},
  };
}

export function validateEvent(event) {
  if (!event || typeof event !== "object") throw new Error("Event must be an object.");
  if (!EVENT_TYPES.includes(event.type))
    throw new Error(`Event type "${event.type}" is not one of: ${EVENT_TYPES.join(", ")}.`);
  if (!event.id) throw new Error("Event is missing an id.");
  return event;
}

/** Short human summary, shared by Telegram and logs. */
export function summarizeEvent(event) {
  const who = event.agent ? `agent ${short(event.agent)}` : "an agent";
  switch (event.type) {
    case "spend":
      return `${who} spent ${event.amountUsdc ?? "?"} USDC${event.merchant ? ` at ${short(event.merchant)}` : ""}`;
    case "rejected":
      return `${who}'s payment was rejected${event.reason ? `: ${event.reason}` : ""}`;
    case "near-cap":
      return `${who} is near its daily cap${event.detail ? ` (${event.detail})` : ""}`;
    case "revoked":
      return `${who} was revoked and can no longer spend`;
    case "approval-needed":
      return `approval needed${event.detail ? `: ${event.detail}` : ""}`;
    default:
      return event.type;
  }
}

export const short = (address) =>
  address && address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
