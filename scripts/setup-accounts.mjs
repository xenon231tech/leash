// One-time testnet setup for the Leash identities (owner, agent,
// agent-b, merchant): friendbot-fund any missing account, add USDC
// trustlines, then acquire testnet USDC via a self path payment
// (XLM -> USDC) up to each target. Agents spend from the vault, so
// agent-b needs only XLM for fees (target 0 USDC).
// Idempotent-ish: safe to re-run; trustline op is a no-op if present.
// Secret keys live in ~/.config/stellar-allowance/<name>.secret (600).
import * as StellarSdk from "@stellar/stellar-sdk";
import {
  loadKeypair,
  submitClassic,
  balances,
  USDC_ASSET,
  USDC_CONTRACT,
} from "./lib.mjs";

const TARGET_USDC = { owner: "100", agent: "5", "agent-b": "0", merchant: "1" };

console.log("USDC contract:", USDC_CONTRACT);

for (const name of ["owner", "agent", "agent-b", "merchant"]) {
  const kp = loadKeypair(name);
  const addr = kp.publicKey();
  console.log(`\n${name}: ${addr}`);

  let before;
  try {
    before = await balances(addr);
  } catch {
    console.log("  account not found, funding via friendbot…");
    const res = await fetch(`https://friendbot.stellar.org?addr=${addr}`);
    if (!res.ok) throw new Error(`friendbot failed for ${name}: HTTP ${res.status}`);
    before = await balances(addr);
  }
  console.log("  before:", JSON.stringify(before));
  const hasTrustline = before.some((b) => b.asset.startsWith("USDC:"));
  const usdcBal = parseFloat(
    before.find((b) => b.asset.startsWith("USDC:"))?.balance ?? "0",
  );

  if (!hasTrustline) {
    const hash = await submitClassic(kp, (b) =>
      b.addOperation(
        StellarSdk.Operation.changeTrust({ asset: USDC_ASSET }),
      ),
    );
    console.log("  trustline tx:", hash);
  }

  const target = parseFloat(TARGET_USDC[name]);
  if (usdcBal < target) {
    // Self-addressed path payment strict-receive: swap XLM for USDC.
    // sendMax is a ceiling, not a quote; testnet XLM is free.
    const hash = await submitClassic(kp, (b) =>
      b.addOperation(
        StellarSdk.Operation.pathPaymentStrictReceive({
          sendAsset: StellarSdk.Asset.native(),
          sendMax: "5000",
          destination: addr,
          destAsset: USDC_ASSET,
          destAmount: TARGET_USDC[name],
          path: [],
        }),
      ),
    );
    console.log(`  acquire ${TARGET_USDC[name]} USDC tx:`, hash);
  }

  console.log("  after:", JSON.stringify(await balances(addr)));
}
