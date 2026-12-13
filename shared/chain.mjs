// Shared read-only Stellar testnet helpers (no secrets in here).
import * as StellarSdk from "@stellar/stellar-sdk";

export const NETWORK_PASSPHRASE = StellarSdk.Networks.TESTNET;
export const RPC_URL = process.env.SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org";
export const USDC_CONTRACT =
  "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
export const USDC_DECIMALS = 7;
export const rpc = new StellarSdk.rpc.Server(RPC_URL);

export const addrScVal = (address) => StellarSdk.Address.fromString(address).toScVal();
export const i128ScVal = (n) => StellarSdk.nativeToScVal(BigInt(n), { type: "i128" });
export const fmtUsdc = (stroops) =>
  (Number(BigInt(stroops)) / 10 ** USDC_DECIMALS)
    .toFixed(7)
    .replace(/0+$/, "")
    .replace(/\.$/, ".0");

/** Simulate a read-only contract call; returns the native return value. */
export async function simulateRead(contractId, method, args, sourceAddress) {
  const account = await rpc.getAccount(sourceAddress);
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: "1000000",
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(new StellarSdk.Contract(contractId).call(method, ...args))
    .setTimeout(60)
    .build();
  const sim = await rpc.simulateTransaction(tx);
  if (sim.error) throw new Error(`simulate ${method}: ${sim.error}`);
  return StellarSdk.scValToNative(sim.result.retval);
}

const jsonSafe = (v) =>
  JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));

/** Live vault state for dashboards / policy endpoints. All values on-chain. */
export async function getVaultState(vaultId, agentAddress, sourceAddress) {
  const [balance, policy, owner, latest] = await Promise.all([
    simulateRead(vaultId, "balance", [], sourceAddress),
    agentAddress
      ? simulateRead(vaultId, "get_policy", [addrScVal(agentAddress)], sourceAddress)
      : Promise.resolve(null),
    simulateRead(vaultId, "owner", [], sourceAddress),
    rpc.getLatestLedger(),
  ]);
  return {
    network: "stellar:testnet",
    vault: vaultId,
    owner,
    token: USDC_CONTRACT,
    balanceStroops: balance.toString(),
    balanceUsdc: fmtUsdc(balance),
    agent: agentAddress ?? null,
    policy: policy ? jsonSafe(policy) : null,
    latestLedger: latest.sequence,
    readAt: new Date().toISOString(),
  };
}

/** Recent vault `pay` events, newest first, with explorer links.
 *  The RPC scans a bounded ledger window per getEvents call, so page
 *  forward with the cursor from ~9k ledgers back (~12h) — enough for
 *  a live activity feed; older history lives on the explorer. */
export async function getRecentPayEvents(vaultId, limit = 10) {
  const latest = await rpc.getLatestLedger();
  const payTopic = StellarSdk.xdr.ScVal.scvSymbol("pay").toXDR("base64");
  const filters = [
    // topic patterns need one segment per topic, "*" = wildcard
    { type: "contract", contractIds: [vaultId], topics: [[payTopic, "*", "*"]] },
  ];
  const found = [];
  let cursor;
  for (let page = 0; page < 20; page++) {
    const res = await rpc.getEvents(
      cursor
        ? { cursor, filters, limit: 100 }
        : { startLedger: Math.max(1, latest.sequence - 9_000), filters, limit: 100 },
    );
    found.push(...(res.events ?? []));
    if (!res.cursor || res.cursor === cursor) break;
    cursor = res.cursor;
    const lastLedger = res.events?.at(-1)?.ledger ?? 0;
    if (lastLedger >= latest.sequence) break;
  }
  return found
    .map((ev) => {
      const topics = ev.topic.map((t) => StellarSdk.scValToNative(t));
      const amount = StellarSdk.scValToNative(ev.value);
      return {
        txHash: ev.txHash,
        ledger: ev.ledger,
        closedAt: ev.ledgerClosedAt,
        agent: topics[1] ?? null,
        merchant: topics[2] ?? null,
        amountStroops: amount.toString(),
        amountUsdc: fmtUsdc(amount),
        explorer: `https://stellar.expert/explorer/testnet/tx/${ev.txHash}`,
      };
    })
    .sort((a, b) => b.ledger - a.ledger)
    .slice(0, limit);
}
