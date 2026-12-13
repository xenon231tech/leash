// Deploy Leash vault to Stellar testnet via Soroban RPC.
// (stellar-cli cannot reach the network through this VM's proxy, so
// deployment uses @stellar/stellar-sdk directly.)
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import * as StellarSdk from "@stellar/stellar-sdk";
import { loadKeypair, rpc, NETWORK_PASSPHRASE, USDC_CONTRACT } from "./lib.mjs";

const WASM_PATH = new URL(
  "../contracts/leash-vault/target/wasm32v1-none/release/leash_vault.wasm",
  import.meta.url,
).pathname;

async function invoke(keypair, operation) {
  const account = await rpc.getAccount(keypair.publicKey());
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: "1000000",
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(operation)
    .setTimeout(120)
    .build();
  const prepared = await rpc.prepareTransaction(tx);
  prepared.sign(keypair);
  const sent = await rpc.sendTransaction(prepared);
  if (sent.status === "ERROR") throw new Error(JSON.stringify(sent));
  let result = await rpc.getTransaction(sent.hash);
  while (result.status === "NOT_FOUND") {
    await new Promise((r) => setTimeout(r, 2000));
    result = await rpc.getTransaction(sent.hash);
  }
  if (result.status !== "SUCCESS")
    throw new Error(`tx ${sent.hash} status ${result.status}`);
  return { hash: sent.hash, result };
}

const owner = loadKeypair("owner");
const wasm = readFileSync(WASM_PATH);
console.log(`wasm: ${wasm.length} bytes, deployer/owner: ${owner.publicKey()}`);

const upload = await invoke(
  owner,
  StellarSdk.Operation.uploadContractWasm({ wasm }),
);
const wasmHash = StellarSdk.scValToNative(upload.result.returnValue);
console.log("upload tx:", upload.hash);
console.log("wasm hash:", Buffer.from(wasmHash).toString("hex"));

const create = await invoke(
  owner,
  StellarSdk.Operation.createCustomContract({
    address: StellarSdk.Address.fromString(owner.publicKey()),
    wasmHash,
    constructorArgs: [
      StellarSdk.Address.fromString(owner.publicKey()).toScVal(),
      StellarSdk.Address.fromString(USDC_CONTRACT).toScVal(),
    ],
  }),
);
const contractId = StellarSdk.Address.fromScVal(create.result.returnValue).toString();
console.log("create tx:", create.hash);
console.log("vault contract:", contractId);

// Preserve the previous deployment for the record (rollback / history).
const deploymentPath = new URL("../deployment.json", import.meta.url);
const previous = existsSync(deploymentPath)
  ? JSON.parse(readFileSync(deploymentPath, "utf8"))
  : null;
const publicKeyOf = (name) => {
  try { return loadKeypair(name).publicKey(); } catch { return null; }
};

writeFileSync(
  deploymentPath,
  JSON.stringify(
    {
      network: "stellar:testnet",
      version: 2,
      vaultContractId: contractId,
      wasmHash: Buffer.from(wasmHash).toString("hex"),
      uploadTx: upload.hash,
      createTx: create.hash,
      owner: owner.publicKey(),
      agents: { agentA: publicKeyOf("agent"), agentB: publicKeyOf("agent-b") },
      merchant: publicKeyOf("merchant"),
      token: USDC_CONTRACT,
      deployedAt: new Date().toISOString(),
      ...(previous?.vaultContractId && previous.vaultContractId !== contractId
        ? { previousVault: previous.vaultContractId }
        : {}),
    },
    null,
    2,
  ) + "\n",
);
console.log("wrote deployment.json");
