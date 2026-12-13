// Leash dashboard server: static landing/app + live testnet state API.
// Read-only chain access (no secrets). Owner actions happen in the
// browser via Varial (formerly Freighter) signing; this server never holds keys.
//
//   node dashboard/server.mjs        # http://localhost:4022
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { getVaultState, getRecentPayEvents, simulateRead, policyView, fmtUsdc } from "../shared/chain.mjs";

const EURC_VAULT = "CCAABMKS2JNKRESVGUGJC4FKQVZ3Q45MUHYVMCF33QMUHR2ZE74AF6FD";
const EURC_TOKEN = "CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ";

const PORT = process.env.DASHBOARD_PORT ?? 4022;
const deployment = JSON.parse(
  readFileSync(new URL("../deployment.json", import.meta.url), "utf8"),
);
const VAULT = process.env.VAULT_CONTRACT_ID ?? deployment.vaultContractId;
const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");

let cache = { at: 0, body: null };
async function state() {
  if (Date.now() - cache.at < 8_000 && cache.body) return cache.body;
  const [vault, payments, eurcVault] = await Promise.all([
    getVaultState(VAULT, deployment.owner),
    getRecentPayEvents(VAULT, 50),
    (async () => {
      try {
        const [balance, allPolicies] = await Promise.all([
          simulateRead(EURC_VAULT, "balance", [], deployment.owner),
          simulateRead(EURC_VAULT, "get_all_policies", [], deployment.owner),
        ]);
        return {
          vaultVersion: 2,
          versionNote: "EURC vault still runs vault v2 (no approval inbox / office hours / category caps)",
          asset: "EURC:GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO",
          token: EURC_TOKEN, vault: EURC_VAULT,
          balanceStroops: balance.toString(), balanceEurc: fmtUsdc(balance),
          agents: (allPolicies ?? []).map(([address, policy]) => ({ address, policy: policyView(policy) })),
        };
      } catch (err) {
        return { vault: EURC_VAULT, vaultVersion: 2, token: EURC_TOKEN, error: String(err?.message ?? err) };
      }
    })(),
  ]);
  cache = { at: Date.now(), body: { ...vault, payments, eurcVault } };
  return cache.body;
}

createServer(async (req, res) => {
  try {
    if (req.url === "/api/state") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify(await state()));
    }
    if (req.url.startsWith("/api/bazaar")) {
      const { default: bazaar } = await import("./api/bazaar.js");
      const q = new URL(req.url, "http://x").searchParams.get("q") ?? "weather";
      let code = 200, body = "";
      await bazaar({ query: { q } }, { setHeader() {}, status(c) { code = c; return this; }, send(b) { body = b; }, json(o) { body = JSON.stringify(o); } });
      res.writeHead(code, { "content-type": "application/json" });
      return res.end(body);
    }
    const staticTypes = { "/owner-core.js": "text/javascript", "/vendor/stellar-sdk.min.js": "text/javascript",
      "/sw.js": "text/javascript", "/manifest.webmanifest": "application/manifest+json", "/icon.svg": "image/svg+xml" };
    if (staticTypes[req.url]) {
      const file = new URL("." + req.url, import.meta.url);
      res.writeHead(200, { "content-type": staticTypes[req.url] + "; charset=utf-8" });
      return res.end(readFileSync(file));
    }
    if (req.url === "/" || req.url === "/index.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(html);
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  } catch (err) {
    res.writeHead(502, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "chain read failed", detail: String(err?.message ?? err) }));
  }
}).listen(PORT, () => {
  console.log(`leash dashboard on http://localhost:${PORT} (vault ${VAULT})`);
});
