// Merchant API entrypoint. Config via env: PORT, MERCHANT_ADDRESS,
// VAULT_CONTRACT_ID, PRICE_USDC, FACILITATOR_URL, LEASH_REPLAY_FILE,
// PROOF_MAX_AGE_SECS, LEASH_ALLOWED_AGENTS (optional agent allowlist).
import { createApp } from "./app.mjs";

const PORT = process.env.PORT ?? 4021;
const { app, leashTerms } = createApp();
app.listen(PORT, () => {
  console.log(`leash merchant api on :${PORT}`);
  console.log(`merchant=${leashTerms.merchant} vault=${leashTerms.vaultContractId ?? "(unset)"} price=${leashTerms.priceUsdc} USDC`);
});
