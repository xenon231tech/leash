// GET /api/docs — index of the public read-only Leash API.
// Full reference: docs/API.md in the repo.
import { guardReadOnly, sendJson, WINDOW, VAULT, VAULT_VERSION } from "./_leash.js";

export default function handler(req, res) {
  if (guardReadOnly(req, res)) return;
  sendJson(res, {
    name: "Leash public API",
    network: "stellar:testnet",
    vault: VAULT,
    vaultVersion: VAULT_VERSION,
    readOnly: true,
    auth: "none — public chain data only, no secrets",
    cors: "GET from any origin",
    window: WINDOW,
    endpoints: [
      { path: "/api/state", description: "Full live demo-vault state: agents, policies, approvals, v4/v5 records, recent payments, EURC vault." },
      { path: "/api/policy", description: "All agent policies. Add ?agent=G… for one agent (404 if no policy)." },
      { path: "/api/payments", description: "Recent payment events. Params: limit (1-50), agent, merchant." },
      { path: "/api/reputation", description: "Merchant reputation scores/flags (vault v5). Add ?merchant=G… for one merchant." },
      { path: "/api/bazaar?q=weather", description: "x402 Bazaar discovery proxy (Stellar pubnet listings, read-only)." },
      { path: "/api/docs", description: "This index." },
    ],
    reference: "https://github.com/xenon231tech/leash/blob/main/docs/API.md",
  }, { maxAge: 60 });
}
