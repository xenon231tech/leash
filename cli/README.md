# Leash CLI

Read-only command line for a Leash vault on Stellar testnet. It never
asks for or handles a secret key — signing stays in your wallet.

```bash
node cli/bin/leash.mjs help
node cli/bin/leash.mjs status
node cli/bin/leash.mjs policy <agent-address>
node cli/bin/leash.mjs spend --limit 5
node cli/bin/leash.mjs templates
node cli/bin/leash.mjs templates research
node cli/bin/leash.mjs csv --out payments.csv
```

The vault is read from `config/deployment.json` (falling back to
`deployment.json`, or `$LEASH_DEPLOYMENT_CONFIG` / `--config`), so a
new deployment needs no code change. `--vault C…` overrides it.
`--state-url URL` reads through a dashboard `/api/state` instead of
Soroban RPC; `--json` gives machine-readable output on every command.

Honest limits: payments come from a bounded RPC ledger window
(~9k ledgers ≈ 12h), so `spend`/`csv` are recent-activity views, not
a full historical export. Older history lives on the explorer.

Tests: `node --test "cli/test/*.test.mjs"` (mock client; live reads
are exercised manually against testnet).
