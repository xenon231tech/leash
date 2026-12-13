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
node cli/bin/leash.mjs v5
node cli/bin/leash.mjs reputation <merchant-address> --min 50
node cli/bin/leash.mjs refunds
node cli/bin/leash.mjs report --format csv --out bookkeeping.csv
node cli/bin/leash.mjs simulate --per-tx 0.10 --daily 5 --allowlist <G…>
```

The vault is read from `config/deployment.json` (falling back to
`deployment.json`, or `$LEASH_DEPLOYMENT_CONFIG` / `--config`), so a
new deployment needs no code change. `--vault C…` overrides it.
`--state-url URL` reads through a dashboard `/api/state` instead of
Soroban RPC; `--json` gives machine-readable output on every command.

`simulate` is an offline what-if replay (caps/allowlist/expiry/
revoke only) — it sends nothing on-chain. `report` is a
bookkeeping export (token-face amounts, not tax advice). `v5` /
`reputation` / `refunds` read vault-v5 records and say so plainly
on a pre-v5 vault instead of inventing data.

Honest limits: payments come from a bounded RPC ledger window
(~9k ledgers ≈ 12h), so `spend`/`csv` are recent-activity views, not
a full historical export. Older history lives on the explorer.

Tests: `node --test "cli/test/*.test.mjs"` (mock client; live reads
are exercised manually against testnet).
