// Leash live state — Vercel serverless version of dashboard/server.mjs
// /api/state. Read-only Stellar testnet queries (Soroban RPC simulate +
// getEvents). No secrets: owner actions sign in-browser via Freighter.
// Logic mirrors shared/chain.mjs (kept self-contained for deployment).
import * as StellarSdk from "@stellar/stellar-sdk";

const NETWORK_PASSPHRASE = StellarSdk.Networks.TESTNET;
const RPC_URL = process.env.SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org";
const USDC_CONTRACT = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const USDC_DECIMALS = 7;
const VAULT =
  process.env.VAULT_CONTRACT_ID ??
  "CA5O6GDSFCIKONKGXGFPH4TBR7HZRSYCTCR3IYXV2ZL73SEJYMWB7VMO";
const OWNER =
  process.env.OWNER_ADDRESS ??
  "GDOEW2OAKV7O5ROZJ3AOCA3W7XJJ3FKBI2BXI57L2UCLHJEKHDAKNEKV";
const AGENT =
  process.env.AGENT_ADDRESS ??
  "GDG74QDZXYPBAT67YBKK7VDHYGTEZBSIWDWKWZKTLFT4OZ6G76YBTU2M";

const rpc = new StellarSdk.rpc.Server(RPC_URL);
const addrScVal = (a) => StellarSdk.Address.fromString(a).toScVal();
const fmtUsdc = (stroops) =>
  (Number(BigInt(stroops)) / 10 ** USDC_DECIMALS)
    .toFixed(7)
    .replace(/0+$/, "")
    .replace(/\.$/, ".0");
const jsonSafe = (v) =>
  JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));

async function simulateRead(contractId, method, args, sourceAddress) {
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

async function getVaultState() {
  const [balance, policy, owner, latest] = await Promise.all([
    simulateRead(VAULT, "balance", [], OWNER),
    simulateRead(VAULT, "get_policy", [addrScVal(AGENT)], OWNER),
    simulateRead(VAULT, "owner", [], OWNER),
    rpc.getLatestLedger(),
  ]);
  return {
    network: "stellar:testnet",
    vault: VAULT,
    owner,
    token: USDC_CONTRACT,
    balanceStroops: balance.toString(),
    balanceUsdc: fmtUsdc(balance),
    agent: AGENT,
    policy: policy ? jsonSafe(policy) : null,
    latestLedger: latest.sequence,
    readAt: new Date().toISOString(),
  };
}

async function getRecentPayEvents(limit = 10) {
  const latest = await rpc.getLatestLedger();
  const payTopic = StellarSdk.xdr.ScVal.scvSymbol("pay").toXDR("base64");
  const filters = [
    { type: "contract", contractIds: [VAULT], topics: [[payTopic, "*", "*"]] },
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

let cache = { at: 0, body: null };

export default async function handler(req, res) {
  try {
    if (Date.now() - cache.at >= 8_000 || !cache.body) {
      const [vault, payments] = await Promise.all([
        getVaultState(),
        getRecentPayEvents(10),
      ]);
      cache = { at: Date.now(), body: { ...vault, payments } };
    }
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "public, s-maxage=8, stale-while-revalidate=30");
    res.status(200).send(JSON.stringify(cache.body));
  } catch (err) {
    res.status(502).json({
      error: "chain read failed",
      detail: String(err?.message ?? err),
    });
  }
}
