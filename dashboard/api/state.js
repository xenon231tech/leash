// GET /api/state — full live Leash demo-vault state (read-only,
// Stellar testnet). Logic lives in _leash.js; see docs/API.md.
import { getState, guardReadOnly, sendJson, sendChainError } from "./_leash.js";

export default async function handler(req, res) {
  if (guardReadOnly(req, res)) return;
  try {
    sendJson(res, await getState());
  } catch (err) {
    sendChainError(res, err);
  }
}
