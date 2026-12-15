// Leash demo merchant API — a paid endpoint with two payment rails:
//
// 1. Stock x402 "exact" scheme (any normal Stellar wallet pays via a
//    facilitator).
// 2. Leash rail: an AI agent pays from its owner's Leash vault via
//    vault.pay(agent, merchant, amount), which enforces the owner's
//    on-chain policy (per-tx cap, daily cap, allowlist, expiry,
//    revoke). The agent presents the settlement tx hash in the
//    `x-leash-payment` header; this server verifies the vault's `pay`
//    event on-chain (strictly, replay-guarded, freshness-checked)
//    before serving.
//
// The 402 challenge advertises Leash terms in the `x-leash-terms`
// header (JSON) and at GET /leash/terms, so a Leash agent needs no
// out-of-band configuration. GET /leash/policy?agent=G... returns the
// agent's live on-chain policy summary.
import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactStellarScheme } from "@x402/stellar/exact/server";
import { readFileSync } from "node:fs";
import { getAgentPolicy, rpc as defaultRpc, USDC_CONTRACT, DEMO_VAULT } from "../shared/chain.mjs";

const deploymentVault = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../deployment.json", import.meta.url), "utf8"))
      .vaultContractId;
  } catch { return DEMO_VAULT; }
})();
import { ReplayStore } from "./replay-store.mjs";
import { createVerifier } from "./verify.mjs";

export function createApp(config = {}) {
  const merchant = config.merchant ?? process.env.MERCHANT_ADDRESS;
  const vault = config.vault ?? process.env.VAULT_CONTRACT_ID ?? deploymentVault;
  const price = config.price ?? process.env.PRICE_USDC ?? "0.05";
  const priceStroops = BigInt(Math.round(parseFloat(price) * 10_000_000));
  const facilitatorUrl =
    config.facilitatorUrl ?? process.env.FACILITATOR_URL ?? "https://www.x402.org/facilitator";
  const maxAgeSecs = config.maxAgeSecs ?? Number(process.env.PROOF_MAX_AGE_SECS ?? 600);
  const rpc = config.rpc ?? defaultRpc;
  if (!merchant) throw new Error("MERCHANT_ADDRESS env is required");

  // Optional merchant-side agent allowlist (comma-separated G addresses
  // in LEASH_ALLOWED_AGENTS). Unset = accept any agent of the vault;
  // each agent's own on-chain policy still gates the payment.
  const allowedAgents =
    config.allowedAgents ??
    (process.env.LEASH_ALLOWED_AGENTS
      ? process.env.LEASH_ALLOWED_AGENTS.split(",").map((a) => a.trim()).filter(Boolean)
      : null);
  const replayStore =
    config.replayStore ??
    new ReplayStore(process.env.LEASH_REPLAY_FILE ?? new URL("./data/redeemed.json", import.meta.url).pathname);
  const verifyLeashPayment = createVerifier({
    rpc, vault, merchant, priceStroops, replayStore, maxAgeSecs, allowedAgents,
  });

  const leashTerms = {
    scheme: "leash-vault",
    network: "stellar:testnet",
    vaultContractId: vault ?? null,
    merchant,
    asset: USDC_CONTRACT,
    amountStroops: priceStroops.toString(),
    priceUsdc: price,
    paymentHeader: "x-leash-payment",
    howToPay:
      "Call vault.pay(agent, merchant, amountStroops) from the agent key, " +
      "then retry this request with header x-leash-payment: <tx hash>. " +
      "The vault enforces the owner's policy on-chain; proofs expire " +
      `after ${maxAgeSecs}s and can be redeemed once.`,
    acceptedAgents: allowedAgents,
    assets: [
      { symbol: "USDC", token: USDC_CONTRACT, vaultContractId: vault ?? null, vaultVersion: 5 },
      {
        symbol: "EURC",
        token: "CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ",
        vaultContractId: "CCAABMKS2JNKRESVGUGJC4FKQVZ3Q45MUHYVMCF33QMUHR2ZE74AF6FD",
        vaultVersion: 2,
        note: "second-asset EURC vault, still vault v2 (USDC demo vault is v5); this endpoint prices in USDC",
      },
    ],
    rails: ["x402-exact", "leash-vault"],
    mpp: "MPP rail cancelled - not offered. Leash policy enforcement applies to the vault rail; amounts above an agent approval threshold queue for owner approval instead of paying instantly.",
    policyEndpoint: "/leash/policy?agent=<agent address>",
    termsEndpoint: "/leash/terms",
  };

  const app = express();
  app.use(express.json());

  app.get("/health", (_req, res) =>
    res.json({ ok: true, merchant, vault: vault ?? null, price, redeemed: replayStore.size }),
  );
  app.get("/leash/terms", (_req, res) => res.json(leashTerms));

  app.get("/leash/policy", async (req, res) => {
    const agent = req.query.agent;
    if (!vault) return res.status(503).json({ error: "vault not configured" });
    if (!/^G[A-Z2-7]{55}$/.test(agent ?? ""))
      return res.status(400).json({ error: "agent query param must be a G address" });
    try {
      res.json(await getAgentPolicy(vault, agent, merchant));
    } catch (err) {
      res.status(502).json({ error: "chain read failed", detail: String(err?.message ?? err) });
    }
  });

  // Leash rail first: presented proof -> verify -> serve or 402.
  // Unpaid requests fall through to the stock x402 middleware, with
  // Leash terms attached so the 402 advertises both rails.
  app.get("/api/protected", async (req, res, next) => {
    const txHash = req.header("x-leash-payment");
    if (!txHash) {
      // Header values must be latin1-safe; strip anything else.
      const headerJson = JSON.stringify(leashTerms).replace(/[^\x20-\x7E]/g, "-");
      res.setHeader("x-leash-terms", headerJson);
      return next();
    }
    try {
      const result = await verifyLeashPayment(txHash);
      if (!result.ok)
        return res.status(402).json({ error: "leash payment rejected", ...result, leash: leashTerms });
      return res.json({
        data: "premium market signal: XLM sentiment 0.72 (demo data)",
        paidVia: "leash",
        agent: result.agent,
        amountStroops: result.amount,
      });
    } catch (err) {
      return res.status(502).json({ error: "verification failed", detail: String(err?.message ?? err) });
    }
  });

  // Stock x402 rail for normal wallets.
  const facilitatorClient = new HTTPFacilitatorClient({ url: facilitatorUrl });
  const resourceServer = new x402ResourceServer(facilitatorClient).register(
    "stellar:testnet",
    new ExactStellarScheme(),
  );
  app.use(
    paymentMiddleware(
      {
        "GET /api/protected": {
          accepts: {
            scheme: "exact",
            price: `$${price}`,
            network: "stellar:testnet",
            payTo: merchant,
          },
          description: "Premium market signal (demo)",
        },
      },
      resourceServer,
    ),
  );

  app.get("/api/protected", (_req, res) =>
    res.json({
      data: "premium market signal: XLM sentiment 0.72 (demo data)",
      paidVia: "x402-exact",
    }),
  );

  return { app, replayStore, leashTerms };
}
