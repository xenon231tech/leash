// Leash CLI core (testable): `leash status|policy|spend|templates|csv`.
// Read-only against Stellar testnet. No secret handling at all: the
// only env vars read are names/URLs (LEASH_DEPLOYMENT_CONFIG,
// LEASH_STATE_URL, SOROBAN_RPC_URL) — never keys or tokens.
import { writeFileSync } from "node:fs";
import {
  LeashClient, loadDeploymentConfig, paymentsToCsv,
} from "../../sdk/src/index.js";
import { listTemplates, loadTemplate } from "../../templates/index.mjs";

export const HELP = `Leash — on-chain spending limits for AI agents (Stellar testnet)

Usage:
  leash status [--json]                 Vault balance + every agent's policy
  leash policy <agent-address> [--json] One agent's live policy
  leash spend [--limit N] [--json]      Recent agent payments (newest first)
  leash templates [name] [--json]       Policy templates (research/trading/content)
  leash csv [--limit N] [--out FILE]    Payments history as CSV (stdout default)
  leash v4 [--json]                     Subscriptions, escrows, links, safeguards
  leash help                            This help

Options:
  --config PATH     Deployment config (default: config/deployment.json,
                    falling back to deployment.json; or $LEASH_DEPLOYMENT_CONFIG)
  --vault C…        Vault contract id override
  --state-url URL   Read via a dashboard /api/state instead of RPC
                    (or $LEASH_STATE_URL)
  --rpc-url URL     Soroban RPC endpoint (or $SOROBAN_RPC_URL)
  --limit N         Payments to fetch (default 10, csv default 100)
  --out FILE        Write CSV to FILE instead of stdout
  --json            Machine-readable output

Read-only: this CLI never asks for or handles a secret key. Signing
stays in your wallet. Payments come from a bounded RPC window
(~12h); older history lives on the explorer.
`;

const VALUE_FLAGS = new Set(["--config", "--vault", "--state-url", "--rpc-url", "--limit", "--out"]);

export function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (VALUE_FLAGS.has(arg)) {
      if (i + 1 >= argv.length) throw new Error(`Option ${arg} needs a value.`);
      flags[arg.slice(2)] = argv[++i];
    } else if (arg === "--json") {
      flags.json = true;
    } else if (arg.startsWith("--")) {
      throw new Error(`Unknown option ${arg}. Run "leash help".`);
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function limit(flags, fallback) {
  if (flags.limit == null) return fallback;
  const n = Number(flags.limit);
  if (!Number.isInteger(n) || n < 1 || n > 500)
    throw new Error(`--limit must be an integer between 1 and 500, got "${flags.limit}".`);
  return n;
}

export function formatStatus(state) {
  const lines = [
    `Leash vault (Stellar testnet)`,
    `  Vault:   ${state.vault}`,
    `  Owner:   ${state.owner}`,
    `  Balance: ${state.balanceUsdc} USDC`,
    `  Agents:  ${state.agentCount ?? state.agents.length} (ledger ${state.latestLedger ?? "?"})`,
  ];
  for (const { address, policy } of state.agents) {
    lines.push("", `  Agent ${address}`);
    lines.push(policy ? formatPolicy(policy, "    ") : "    (no policy)");
  }
  return lines.join("\n");
}

export function formatPolicy(policy, indent = "") {
  if (!policy) return `${indent}No policy for this agent.`;
  return [
    `${indent}Status:        ${policy.status}`,
    `${indent}Per-tx cap:    ${policy.perTxCapUsdc} USDC`,
    `${indent}Daily cap:     ${policy.dailyCapUsdc} USDC`,
    `${indent}Spent today:   ${policy.spentTodayUsdc} USDC (${policy.dailyUsedPct}%)`,
    `${indent}Remaining:     ${policy.remainingTodayUsdc} USDC`,
    `${indent}Allowlist:     ${policy.allowlist?.length ?? 0} merchant(s)`,
    `${indent}Expires:       ${new Date(Number(policy.expiry) * 1000).toISOString()}`,
  ].join("\n");
}

export function formatSpend(payments) {
  if (!payments.length)
    return "No payments in the recent RPC window (~12h). Older history: https://stellar.expert/explorer/testnet";
  return payments.map((p) =>
    `${p.closedAt}  ${p.amountUsdc} USDC  agent ${p.agent} -> merchant ${p.merchant}\n  ${p.explorer}`,
  ).join("\n");
}

export function formatTemplates(templates) {
  return templates.map((t) => [
    `${t.id} — ${t.name} (risk: ${t.risk})`,
    `  ${t.description}`,
    `  Per-tx ${t.perTxCapUsdc} USDC · daily ${t.dailyCapUsdc} USDC · expiry ${t.expiryDays} days · near-cap alert at ${t.nearCapThresholdPct}%`,
    `  Use: ${t.useCase}`,
  ].join("\n")).join("\n\n");
}

function defaultClient(flags, env) {
  const deployment = loadDeploymentConfig({ path: flags.config ?? null, env });
  return new LeashClient({
    deployment,
    vaultId: flags.vault ?? undefined,
    stateUrl: flags["state-url"] ?? env.LEASH_STATE_URL ?? undefined,
    rpcUrl: flags["rpc-url"] ?? env.SOROBAN_RPC_URL ?? undefined,
  });
}

/**
 * run(argv, { stdout, stderr, env, clientFactory }) -> exit code.
 * clientFactory(flags, env) is injectable for tests.
 */
export async function run(argv, {
  stdout = (s) => process.stdout.write(s),
  stderr = (s) => process.stderr.write(s),
  env = process.env,
  clientFactory = defaultClient,
} = {}) {
  try {
    const { positional, flags } = parseArgs(argv);
    const [command, arg] = positional;
    const print = (text) => stdout(text.endsWith("\n") ? text : text + "\n");
    const printJson = (value) => print(JSON.stringify(value, null, 2));

    switch (command) {
      case undefined:
      case "help":
      case "--help":
        print(HELP);
        return command === undefined ? 1 : 0;
      case "templates": {
        const templates = arg ? [loadTemplate(arg)] : listTemplates();
        flags.json ? printJson(arg ? templates[0] : templates)
          : print(formatTemplates(templates));
        return 0;
      }
      case "status": {
        const state = await clientFactory(flags, env).getState();
        flags.json ? printJson(state) : print(formatStatus(state));
        return 0;
      }
      case "policy": {
        if (!arg) throw new Error("Usage: leash policy <agent-address>");
        const policy = await clientFactory(flags, env).getPolicy(arg);
        if (flags.json) printJson({ agent: arg, policy });
        else print(`Agent ${arg}\n${formatPolicy(policy, "  ")}`);
        return policy ? 0 : 1;
      }
      case "spend": {
        const payments = await clientFactory(flags, env).getPayments(limit(flags, 10));
        flags.json ? printJson(payments) : print(formatSpend(payments));
        return 0;
      }
      case "v4": {
        const v4 = await clientFactory(flags, env).getV4State();
        if (flags.json) printJson(v4);
        else {
          print(`Subscriptions: ${(v4.subscriptions ?? []).filter(x => x.active).length} active / ${(v4.subscriptions ?? []).length} total`);
          print(`Escrows: ${(v4.escrows ?? []).length} · reserved ${v4.escrowReservedStroops} stroops`);
          print(`Budget links: ${(v4.budgetLinks ?? []).length}`);
          print(`Oracle: ${v4.oracle?.oracle ?? "not set"} (${v4.oracle?.asset ?? "-"})`);
          print(`Multi-sig co-signers: ${v4.multisig?.signers?.length ?? 0}`);
          print(`Dead-man: ${v4.deadman?.backup ? "armed -> " + v4.deadman.backup : "not set"}`);
        }
        return 0;
      }
      case "csv": {
        const payments = await clientFactory(flags, env).getPayments(limit(flags, 100));
        const csv = paymentsToCsv(payments);
        if (flags.out) {
          writeFileSync(flags.out, csv);
          print(`Wrote ${payments.length} payment(s) to ${flags.out}`);
        } else {
          stdout(csv);
        }
        return 0;
      }
      default:
        stderr(`Unknown command "${command}". Run "leash help".\n`);
        return 1;
    }
  } catch (err) {
    stderr(`Error: ${err.message ?? err}\n`);
    return 1;
  }
}
