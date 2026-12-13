// GET /api/payments[?limit=1..50][&agent=G...][&merchant=G...]
// Public read-only recent payment events. Honest window: ~9,000
// ledgers / max 50 rows — not full history. See docs/API.md.
import { getState, guardReadOnly, sendJson, sendChainError, queryParam, ADDRESS_RE, WINDOW } from "./_leash.js";

export default async function handler(req, res) {
  if (guardReadOnly(req, res)) return;
  const agent = queryParam(req, "agent");
  const merchant = queryParam(req, "merchant");
  for (const [name, value] of [["agent", agent], ["merchant", merchant]]) {
    if (value != null && !ADDRESS_RE.test(String(value)))
      return sendJson(res, { error: `invalid ${name} address`,
        detail: `${name} must be a Stellar address (G…, 56 characters).` }, { status: 400, maxAge: 0 });
  }
  let limit = Number(queryParam(req, "limit") ?? WINDOW.paymentsMax);
  if (!Number.isFinite(limit)) limit = WINDOW.paymentsMax;
  limit = Math.max(1, Math.min(WINDOW.paymentsMax, Math.floor(limit)));
  try {
    const s = await getState();
    let payments = s.payments ?? [];
    if (agent) payments = payments.filter((p) => p.agent === agent);
    if (merchant) payments = payments.filter((p) => p.merchant === merchant);
    return sendJson(res, {
      network: s.network, vault: s.vault, vaultVersion: s.vaultVersion,
      readAt: s.readAt, window: WINDOW,
      count: Math.min(payments.length, limit),
      payments: payments.slice(0, limit),
    });
  } catch (err) {
    sendChainError(res, err);
  }
}
