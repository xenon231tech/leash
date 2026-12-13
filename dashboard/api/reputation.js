// GET /api/reputation[?merchant=G...] — public read-only merchant
// reputation scores/flags (vault v5). On a v4 vault every record is
// null and v5Available is false — labeled, never invented.
// See docs/API.md.
import { getState, guardReadOnly, sendJson, sendChainError, queryParam, ADDRESS_RE } from "./_leash.js";

export default async function handler(req, res) {
  if (guardReadOnly(req, res)) return;
  const merchant = queryParam(req, "merchant");
  if (merchant != null && !ADDRESS_RE.test(String(merchant))) {
    return sendJson(res, { error: "invalid merchant address",
      detail: "merchant must be a Stellar address (G…, 56 characters)." }, { status: 400, maxAge: 0 });
  }
  try {
    const s = await getState();
    const base = { network: s.network, vault: s.vault, vaultVersion: s.vaultVersion,
      v5Available: Boolean(s.v5Available), minReputation: s.minReputation ?? null,
      readAt: s.readAt,
      note: s.v5Available
        ? "Scores are owner-set on-chain (0-100). A null record means no score was set for that merchant."
        : "Merchant reputation needs vault v5; the current demo vault does not expose it yet, so no scores are shown." };
    const all = s.merchantReputation ?? {};
    if (merchant)
      return sendJson(res, { ...base, merchant, reputation: all[merchant] ?? null,
        category: s.merchantCategories?.[merchant] ?? null });
    return sendJson(res, { ...base,
      merchants: Object.entries(all).map(([address, reputation]) => ({
        merchant: address, reputation,
        category: s.merchantCategories?.[address] ?? null })) });
  } catch (err) {
    sendChainError(res, err);
  }
}
