// Real testnet proof of ALL owner actions through the exact shared
// code path the browser uses (dashboard/owner-core.js), signed with
// the demo owner keypair instead of Varial.
//   node scripts/prove-owner-actions.mjs
// Sequence leaves the vault as found: deposit 1 -> set_policy
// (0,10/5, comma input) -> revoke agent A -> set_policy re-enable ->
// withdraw 1. Prints tx hashes; secrets never printed.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as S from "@stellar/stellar-sdk";
import { loadKeypair } from "./lib.mjs";

createRequire(import.meta.url)("../dashboard/owner-core.js");
const core = globalThis.LeashOwnerCore;
const deployment = JSON.parse(readFileSync(new URL("../deployment.json", import.meta.url), "utf8"));
const owner = loadKeypair("owner");
if (owner.publicKey() !== deployment.owner) throw new Error("owner key mismatch");

const sign = async (xdr) => {
  const tx = S.TransactionBuilder.fromXDR(xdr, S.Networks.TESTNET);
  tx.sign(owner);
  return tx.toXDR();
};
const base = {
  sdk: S, vault: deployment.vaultContractId,
  walletAddress: owner.publicKey(), ownerAddress: deployment.owner,
  sign, onStatus: (m) => console.log("  " + m),
};
const inputs = {
  amount: "1", perTxCap: "0,10", dailyCap: "5",
  agent: deployment.agents.agentA, allowlist: deployment.merchant,
};
for (const action of ["deposit", "set_policy", "revoke", "set_policy", "withdraw"]) {
  const label = action === "set_policy" && inputs._reenable ? "set_policy (re-enable)" : action;
  console.log(label + ":");
  const res = await core.executeOwnerAction({ ...base, action, inputs });
  console.log(`  CONFIRMED ${label} ${res.hash}`);
  if (action === "revoke") inputs._reenable = true;
}
console.log("ALL OWNER ACTIONS PROVEN ON TESTNET");
