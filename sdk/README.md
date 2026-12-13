# @leash/agent

SDK for [Leash](https://github.com/xenon231tech/leash): on-chain
spending limits for AI agents on **Stellar testnet**. Read a vault's
live state (balance, per-agent policies, recent payments) and build
unsigned vault transactions for an owner or agent to sign with their
own wallet.

This package **never holds or asks for a secret key**. Transaction
builders return XDR; `submitWithSigner` hands prepared XDR to your
sign callback. The vault address is never hardcoded — pass it
explicitly or load a deployment config (`config/deployment.json`,
falling back to `deployment.json`).

## Install

```bash
npm install @leash/agent   # not yet published; use the local sdk/ directory
```

Requires Node ≥ 22. Depends on `@stellar/stellar-sdk` ^17.5.0.

## Read live state

```js
import { clientFromConfig } from "@leash/agent";

const client = clientFromConfig(); // reads config/deployment.json
const state = await client.getState();
console.log(state.balanceUsdc, state.agents.map((a) => a.policy.status));

const policy = await client.getPolicy("G…agent");
console.log(policy.perTxCapUsdc, policy.spentTodayUsdc, policy.remainingTodayUsdc);

const payments = await client.getPayments(10);   // newest first, ~12h RPC window
const csv = await client.getPaymentsCsv(100);    // RFC 4180 CSV text
```

Or construct a client directly (also how you point at a dashboard
`/api/state` instead of RPC simulation):

```js
import { LeashClient } from "@leash/agent";
const client = new LeashClient({ vaultId: "C…", sourceAddress: "G…owner" });
const viaDashboard = new LeashClient({ vaultId: "C…", stateUrl: "https://…/api/state" });
```

## Build + submit transactions

```js
const built = await client.buildSetPolicyTx({
  owner: "G…owner", agent: "G…agent",
  perTxCap: "0.10", dailyCap: "5.00", expiryDays: 30,
  allowlist: ["G…merchant"],
});
console.log(built.summary); // human-readable, check before signing
const { hash, status } = await client.submitWithSigner(built, async (xdr) => {
  return myWallet.sign(xdr); // your signer; the SDK never sees a key
});
```

Builders: `buildPayTx` (agent), `buildSetPolicyTx`, `buildRevokeTx`,
`buildDepositTx`, `buildWithdrawTx` (owner). Vault v5 (phase 9):
`buildPayAgentTx`, `buildSetTopupConfigTx` + `buildTokenApproveTx`
(owner allowance) + `buildExecuteTopupTx`, `buildRollbackPolicyTx`,
`buildSetTeamRoleTx`, `buildSetMerchantReputationTx` /
`buildSetMinReputationTx`, `buildRequestRefundTx` /
approve/reject/cancel; readers `getV5State()`, `getTopupConfig()`,
`getPolicyVersions(agent)`, `getTeamMembers()`,
`getMerchantReputation(merchant)`, `getRefundRequests()` (all
degrade to `null` on a pre-v5 vault). Offline helpers:
`simulatePolicy()` / `comparePolicies()` (what-if replay, labeled
limits), `taxReport()` / `taxReportToCsv()` (bookkeeping export,
not tax advice), `HUMAN_ALLOWANCE_PRESETS` (kids/employees),
`reputationView()`. No yield/APY is promised anywhere — see
`docs/BLEND-YIELD.md` in the repo. Inputs are validated
before any signing prompt (amounts, caps ordering, addresses,
non-empty allowlist). Simulation rejections throw with
`err.contractError = { code, name }` (e.g. `PerTxCapExceeded`) and
nothing is submitted.

## Helpers

- `parseAmountToStroops("0,10")` → `1000000n`; `formatStroops(500000n)` → `"0.05"`
- `policyView(rawPolicy)` — effective spent-today (UTC day rollover),
  remaining, `dailyUsedPct`, status
- `paymentsToCsv(payments)` — proper RFC 4180 quoting
- `loadDeploymentConfig()` / `normalizeDeployment()` — testnet-only
  guard: a non-testnet config is refused, never silently used
- `parseContractError(text)` — `Error(Contract, #7)` → `PerTxCapExceeded`

## Honest limits

- Testnet only. A mainnet config is rejected by design.
- `getPayments` scans a bounded RPC ledger window (~9k ledgers ≈
  12h). It is an activity feed, not a full historical export; older
  history lives on the explorer.
- Built transactions are unsigned and unprepared until
  `submitWithSigner` (or your own prepare/sign flow) runs.

Tests: `node --test "sdk/test/*.test.mjs"` · Package check: `npm pack --dry-run`
(in `sdk/`).
