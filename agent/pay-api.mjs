// Pay any x402 endpoint on Stellar testnet with the stock exact
// scheme (agent's own balance, no Leash policy). Usage:
//   node agent/pay-api.mjs <url>
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { wrapFetchWithPaymentFromConfig, decodePaymentResponseHeader } from "@x402/fetch";
import { ExactStellarScheme, createEd25519Signer } from "@x402/stellar";

const url = process.argv[2];
if (!url) throw new Error("usage: node agent/pay-api.mjs <url>");
const secret = readFileSync(
  join(homedir(), ".config/stellar-allowance/agent.secret"),
  "utf8",
).trim();
const signer = createEd25519Signer(secret, "stellar:testnet");
const fetchWithPayment = wrapFetchWithPaymentFromConfig(fetch, {
  schemes: [{ network: "stellar:testnet", client: new ExactStellarScheme(signer) }],
});
const res = await fetchWithPayment(url);
console.log("status:", res.status);
const pr = res.headers.get("payment-response");
if (pr) console.log("settlement:", JSON.stringify(decodePaymentResponseHeader(pr)));
console.log("body:", (await res.text()).slice(0, 300));
