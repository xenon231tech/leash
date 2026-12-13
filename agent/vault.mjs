// Soroban vault calls from Node (stellar-cli cannot reach the network
// through this VM's proxy, so everything goes through the JS SDK).
import * as StellarSdk from "@stellar/stellar-sdk";
import { NETWORK_PASSPHRASE, rpc, addrScVal, i128ScVal } from "../shared/chain.mjs";

export const ERROR_NAMES = {
  1: "AlreadyInitialized", 2: "NotInitialized", 3: "InvalidAmount",
  4: "NoPolicy", 5: "Revoked", 6: "Expired", 7: "PerTxCapExceeded",
  8: "DailyCapExceeded", 9: "MerchantNotAllowed",
  10: "InsufficientBalance", 11: "InvalidPolicy", 12: "TooManyAgents",
  13: "ApprovalRequired", 14: "ApprovalNotRequired",
  15: "OutsideOfficeHours", 16: "CategoryCapExceeded",
  17: "MerchantUncategorized", 18: "PendingNotFound",
  19: "PendingNotPending", 20: "PendingExpired",
  21: "PendingNotExpired", 22: "TooManyPending", 23: "InvalidRequest",
};

export function parseContractError(text) {
  const m = String(text).match(/Error\(Contract, #(\d+)\)/);
  return m ? { code: Number(m[1]), name: ERROR_NAMES[Number(m[1])] ?? `ContractError#${m[1]}` } : null;
}

async function buildTx(keypair, vaultId, method, args) {
  const account = await rpc.getAccount(keypair.publicKey());
  return new StellarSdk.TransactionBuilder(account, {
    fee: "1000000",
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(new StellarSdk.Contract(vaultId).call(method, ...args))
    .setTimeout(120)
    .build();
}

async function poll(hash) {
  let result = await rpc.getTransaction(hash);
  for (let i = 0; result.status === "NOT_FOUND" && i < 30; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    result = await rpc.getTransaction(hash);
  }
  return result;
}

/**
 * Call a vault method and submit. Returns {hash, status}.
 * Throws with .contractError set when simulation rejects the call
 * (nothing is submitted in that case).
 */
export async function callVault(keypair, vaultId, method, args) {
  const tx = await buildTx(keypair, vaultId, method, args);
  const sim = await rpc.simulateTransaction(tx);
  if (sim.error) {
    const err = new Error(`${method} rejected in simulation: ${sim.error}`);
    err.contractError = parseContractError(sim.error);
    err.simulationOnly = true;
    throw err;
  }
  const prepared = await rpc.prepareTransaction(tx);
  prepared.sign(keypair);
  const sent = await rpc.sendTransaction(prepared);
  if (sent.status === "ERROR") throw new Error(`send ${method}: ${JSON.stringify(sent)}`);
  const result = await poll(sent.hash);
  if (result.status !== "SUCCESS")
    throw new Error(`${method} tx ${sent.hash} status ${result.status}`);
  return {
    hash: sent.hash, status: result.status,
    retval: result.returnValue ? StellarSdk.scValToNative(result.returnValue) : null,
  };
}

/**
 * Submit a call that simulation says will fail, to get an on-chain
 * failed tx as proof. Reuses the footprint/resources from simulating a
 * valid-shaped call. Returns {hash, status, contractError} or null if
 * the network refuses it before inclusion.
 */
export async function submitExpectingFailure(keypair, vaultId, method, args, footprintArgs) {
  const simTx = await buildTx(keypair, vaultId, method, footprintArgs);
  const sim = await rpc.simulateTransaction(simTx);
  if (sim.error || !sim.transactionData) return null;
  const account = await rpc.getAccount(keypair.publicKey());
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: String(100_000 + Number(sim.minResourceFee ?? 0)),
    networkPassphrase: NETWORK_PASSPHRASE,
    sorobanData: sim.transactionData.build(),
  })
    .addOperation(new StellarSdk.Contract(vaultId).call(method, ...args))
    .setTimeout(120)
    .build();
  tx.sign(keypair);
  const sent = await rpc.sendTransaction(tx);
  if (sent.status === "ERROR") return null;
  const result = await poll(sent.hash);
  return { hash: sent.hash, status: result.status };
}

/** Simulate only; returns parsed contract error or null if it would succeed. */
export async function simulateVault(keypair, vaultId, method, args) {
  const tx = await buildTx(keypair, vaultId, method, args);
  const sim = await rpc.simulateTransaction(tx);
  return sim.error ? parseContractError(sim.error) ?? { name: String(sim.error).slice(0, 200) } : null;
}

export const payArgs = (agent, merchant, stroops) => [
  addrScVal(agent), addrScVal(merchant), i128ScVal(stroops),
];

/** Args for agent request_payment(agent, merchant, amount, ttlSecs):
 *  the above-approval-threshold path (vault v3). Returns a pending id
 *  the owner approves/rejects from the approval inbox. */
export const requestPaymentArgs = (agent, merchant, stroops, ttlSecs = 3600) => [
  addrScVal(agent), addrScVal(merchant), i128ScVal(stroops),
  StellarSdk.nativeToScVal(BigInt(ttlSecs), { type: "u64" }),
];

/** Args for owner set_policy(agent, perTxCap, dailyCap, expiry, allowlist). */
export const setPolicyArgs = (agent, perTxStroops, dailyStroops, expirySecs, allowlist) => [
  addrScVal(agent),
  i128ScVal(perTxStroops),
  i128ScVal(dailyStroops),
  StellarSdk.nativeToScVal(BigInt(expirySecs), { type: "u64" }),
  StellarSdk.xdr.ScVal.scvVec(allowlist.map(addrScVal)),
];

/** Args for v5 pay_agent(agent, to_agent, amount): agent-to-agent
 *  payment under the paying agent's policy (phase 9; signature
 *  assumption documented in docs/INTEGRATION.md). */
export const payAgentArgs = (agent, toAgent, stroops) => [
  addrScVal(agent), addrScVal(toAgent), i128ScVal(stroops),
];
