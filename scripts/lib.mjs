// Shared helpers for Leash testnet scripts.
// Secrets live in ~/.config/stellar-allowance/cli/identity/<name>.toml
// (created by `stellar keys generate`, mode 600). Never commit them.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as StellarSdk from "@stellar/stellar-sdk";

export const NETWORK_PASSPHRASE = StellarSdk.Networks.TESTNET;
export const HORIZON_URL = "https://horizon-testnet.stellar.org";
export const RPC_URL = "https://soroban-testnet.stellar.org";

// Testnet USDC (Circle test issuer). SAC contract:
// CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA
export const USDC_ISSUER =
  "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
export const USDC_ASSET = new StellarSdk.Asset("USDC", USDC_ISSUER);
export const USDC_CONTRACT = USDC_ASSET.contractId(NETWORK_PASSPHRASE);
export const USDC_DECIMALS = 7;

export const horizon = new StellarSdk.Horizon.Server(HORIZON_URL);
export const rpc = new StellarSdk.rpc.Server(RPC_URL);

export function loadKeypair(name) {
  // Exported once via `stellar keys secret <name>` (mode 600).
  const path = join(homedir(), ".config/stellar-allowance", `${name}.secret`);
  return StellarSdk.Keypair.fromSecret(readFileSync(path, "utf8").trim());
}

export async function submitClassic(keypair, buildOps) {
  const account = await horizon.loadAccount(keypair.publicKey());
  const builder = new StellarSdk.TransactionBuilder(account, {
    fee: StellarSdk.BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  });
  buildOps(builder);
  const tx = builder.setTimeout(120).build();
  tx.sign(keypair);
  const res = await horizon.submitTransaction(tx);
  return res.hash;
}

export async function balances(address) {
  const account = await horizon.loadAccount(address);
  return account.balances.map((b) => ({
    asset:
      b.asset_type === "native" ? "XLM" : `${b.asset_code}:${b.asset_issuer}`,
    balance: b.balance,
  }));
}

export const usdc = (whole) => BigInt(Math.round(whole * 10 ** USDC_DECIMALS));
export const fmtUsdc = (stroops) =>
  (Number(stroops) / 10 ** USDC_DECIMALS).toFixed(7).replace(/0+$/, "").replace(/\.$/, ".0");
