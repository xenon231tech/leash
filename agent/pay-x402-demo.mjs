// Prove stock x402 on Stellar testnet: pay Stellar's own demo endpoint
// (0.01 testnet USDC) from the agent account using @x402/stellar.
// This is the "no leash" baseline: the agent's own key pays directly,
// bounded only by its balance. Leash adds the on-chain policy on top.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { wrapFetchWithPaymentFromConfig, decodePaymentResponseHeader } from "@x402/fetch";
import { ExactStellarScheme, createEd25519Signer } from "@x402/stellar";

const URL = "https://stellar.org/x402-demo/api/protected/testnet";
const secret = readFileSync(
  join(homedir(), ".config/stellar-allowance/agent.secret"),
  "utf8",
).trim();

// 1. Read the 402 challenge before paying anything.
const challenge = await fetch(URL);
console.log("unpaid status:", challenge.status);
const required = challenge.headers.get("payment-required");
if (required) {
  const terms = JSON.parse(Buffer.from(required, "base64").toString("utf8"));
  console.log("challenge terms:", JSON.stringify(terms, null, 2));
}

// 2. Pay with the stock exact scheme.
const signer = createEd25519Signer(secret, "stellar:testnet");
console.log("payer:", signer.address);
const fetchWithPayment = wrapFetchWithPaymentFromConfig(fetch, {
  schemes: [{ network: "stellar:testnet", client: new ExactStellarScheme(signer) }],
});

const res = await fetchWithPayment(URL);
console.log("paid status:", res.status);
const paymentResponse = res.headers.get("payment-response");
if (paymentResponse) {
  console.log("settlement:", JSON.stringify(decodePaymentResponseHeader(paymentResponse), null, 2));
}
const body = await res.text();
console.log("body (first 300 chars):", body.slice(0, 300));
