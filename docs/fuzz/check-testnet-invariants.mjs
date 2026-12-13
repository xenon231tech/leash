#!/usr/bin/env node
// Read-only invariant check against the live testnet vault (simulation
// only, no transaction, no keys). Run: node docs/fuzz/check-testnet-invariants.mjs
// Checks: registry <= 64, per_tx <= daily, spent_today <= daily_cap
// (for the current UTC bucket), allowlist sizes, vault balance >= 0.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { simulateRead, addrScVal } from "../../shared/chain.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const dep = JSON.parse(readFileSync(join(root, "deployment.json"), "utf8"));
const vault = dep.vaultContractId;
const source = dep.owner; // simulation source only; nothing is signed

const [agents, all, balance, owner, token] = await Promise.all([
  simulateRead(vault, "get_agents", [], source),
  simulateRead(vault, "get_all_policies", [], source),
  simulateRead(vault, "balance", [], source),
  simulateRead(vault, "owner", [], source),
  simulateRead(vault, "token", [], source),
]);

const today = BigInt(Math.floor(Date.now() / 1000 / 86_400));
let fail = 0;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"} ${msg}`); if (!cond) fail++; };

ok(agents.length <= 64, `registry size ${agents.length} <= 64`);
ok(all.length === agents.length,
  `get_all_policies returns ${all.length}/${agents.length} policies (a shortfall means an archived/missing policy entry)`);
ok(BigInt(balance) >= 0n, `vault balance ${balance} stroops >= 0`);
ok(owner === dep.owner, `owner matches deployment.json (${owner})`);
ok(token === dep.token, `token matches deployment.json (${token})`);

for (const [agent, p] of all) {
  const perTx = BigInt(p.per_tx_cap), daily = BigInt(p.daily_cap);
  const spent = BigInt(p.spent_today), bucket = BigInt(p.day_bucket);
  ok(perTx > 0n && perTx <= daily, `${agent.slice(0, 8)}… per_tx ${perTx} <= daily ${daily}`);
  if (bucket === today)
    ok(spent <= daily, `${agent.slice(0, 8)}… spent_today ${spent} <= daily ${daily} (bucket ${bucket} = today)`);
  else
    console.log(`INFO ${agent.slice(0, 8)}… stored spent ${spent} is from bucket ${bucket} (today ${today}); effective spent = 0 until next pay`);
  console.log(`INFO ${agent.slice(0, 8)}… allowlist=${p.allowlist.length} revoked=${p.revoked} expiry=${p.expiry}`);
}
console.log(fail ? `\n${fail} invariant(s) FAILED` : "\nall live invariants hold");
process.exit(fail ? 1 : 0);
