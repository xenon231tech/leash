// Clean-checkout bootstrap for `npm run demo`.
//
// If the maintainer's local keys exist (~/.config/stellar-allowance/),
// the demo runs against the shared demo vault from deployment.json.
// Otherwise (a judge cloning the repo fresh) it creates everything
// itself on testnet: ephemeral keypairs, friendbot funding, USDC
// trustlines, test USDC via an XLM path payment, and a brand-new
// vault deployed from the already-uploaded public WASM hash.
// No secret keys, accounts, or setup steps are needed from the user.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as StellarSdk from "@stellar/stellar-sdk";
import {
  loadKeypair, submitClassic, balances, rpc,
  NETWORK_PASSPHRASE, USDC_ASSET, USDC_CONTRACT,
} from "../scripts/lib.mjs";

const KEY_NAMES = ["owner", "agent", "agent-b", "merchant"];
const keyPath = (name) =>
  join(homedir(), ".config/stellar-allowance", `${name}.secret`);

export function hasLocalKeys() {
  return KEY_NAMES.every((n) => existsSync(keyPath(n)));
}

async function friendbot(addr) {
  const res = await fetch(`https://friendbot.stellar.org?addr=${addr}`);
  if (!res.ok) throw new Error(`friendbot failed for ${addr}: HTTP ${res.status}`);
}

async function ensureUsdc(kp, target) {
  const addr = kp.publicKey();
  let bal = await balances(addr);
  if (!bal.some((b) => b.asset.startsWith("USDC:"))) {
    await submitClassic(kp, (b) =>
      b.addOperation(StellarSdk.Operation.changeTrust({ asset: USDC_ASSET })));
    bal = await balances(addr);
  }
  const have = parseFloat(
    bal.find((b) => b.asset.startsWith("USDC:"))?.balance ?? "0");
  if (have < target) {
    await submitClassic(kp, (b) =>
      b.addOperation(StellarSdk.Operation.pathPaymentStrictReceive({
        sendAsset: StellarSdk.Asset.native(),
        sendMax: "5000",
        destination: addr,
        destAsset: USDC_ASSET,
        destAmount: String(target),
        path: [],
      })));
  }
}

async function deployVault(owner, wasmHashHex) {
  const account = await rpc.getAccount(owner.publicKey());
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: "1000000",
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(StellarSdk.Operation.createCustomContract({
      address: StellarSdk.Address.fromString(owner.publicKey()),
      wasmHash: Buffer.from(wasmHashHex, "hex"),
      constructorArgs: [
        StellarSdk.Address.fromString(owner.publicKey()).toScVal(),
        StellarSdk.Address.fromString(USDC_CONTRACT).toScVal(),
      ],
    }))
    .setTimeout(120)
    .build();
  const prepared = await rpc.prepareTransaction(tx);
  prepared.sign(owner);
  const sent = await rpc.sendTransaction(prepared);
  if (sent.status === "ERROR") throw new Error(JSON.stringify(sent));
  let result = await rpc.getTransaction(sent.hash);
  while (result.status === "NOT_FOUND") {
    await new Promise((r) => setTimeout(r, 2000));
    result = await rpc.getTransaction(sent.hash);
  }
  if (result.status !== "SUCCESS")
    throw new Error(`vault deploy tx ${sent.hash} status ${result.status}`);
  return {
    vault: StellarSdk.Address.fromScVal(result.returnValue).toString(),
    hash: sent.hash,
  };
}

// Returns { vault, owner, agentA, agentB, merchant, fresh }.
export async function bootstrapDemo() {
  const deployment = JSON.parse(
    readFileSync(new URL("../deployment.json", import.meta.url), "utf8"));

  if (hasLocalKeys() && process.env.LEASH_DEMO_FRESH !== "1") {
    return {
      vault: deployment.vaultContractId,
      owner: loadKeypair("owner"),
      agentA: loadKeypair("agent"),
      agentB: loadKeypair("agent-b"),
      merchant: loadKeypair("merchant"),
      fresh: false,
    };
  }

  console.log("No local Leash keys found — clean-checkout mode:");
  console.log("creating ephemeral testnet accounts and a fresh vault…");
  const owner = StellarSdk.Keypair.random();
  const agentA = StellarSdk.Keypair.random();
  const agentB = StellarSdk.Keypair.random();
  const merchant = StellarSdk.Keypair.random();
  for (const kp of [owner, agentA, agentB, merchant]) {
    await friendbot(kp.publicKey());
  }
  console.log("  friendbot funded owner/agent A/agent B/merchant");
  await ensureUsdc(owner, 20);
  await ensureUsdc(merchant, 1);
  console.log("  USDC trustlines + test USDC ready");
  const { vault, hash } = await deployVault(owner, deployment.wasmHash);
  console.log(`  fresh vault ${vault}`);
  console.log(`  deploy tx https://stellar.expert/explorer/testnet/tx/${hash}`);
  return { vault, owner, agentA, agentB, merchant, fresh: true };
}
