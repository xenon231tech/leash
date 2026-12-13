// Leash dashboard server: static landing/app + live testnet state API.
// Read-only chain access (no secrets). Owner actions happen in the
// browser via Freighter signing; this server never holds keys.
//
//   node dashboard/server.mjs        # http://localhost:4022
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { getVaultState, getRecentPayEvents } from "../shared/chain.mjs";

const PORT = process.env.DASHBOARD_PORT ?? 4022;
const deployment = JSON.parse(
  readFileSync(new URL("../deployment.json", import.meta.url), "utf8"),
);
const VAULT = process.env.VAULT_CONTRACT_ID ?? deployment.vaultContractId;
const AGENT =
  process.env.AGENT_ADDRESS ?? "GDG74QDZXYPBAT67YBKK7VDHYGTEZBSIWDWKWZKTLFT4OZ6G76YBTU2M";
const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");

let cache = { at: 0, body: null };
async function state() {
  if (Date.now() - cache.at < 8_000 && cache.body) return cache.body;
  const [vault, payments] = await Promise.all([
    getVaultState(VAULT, AGENT, deployment.owner),
    getRecentPayEvents(VAULT, 10),
  ]);
  cache = { at: Date.now(), body: { ...vault, payments } };
  return cache.body;
}

createServer(async (req, res) => {
  try {
    if (req.url === "/api/state") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify(await state()));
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
