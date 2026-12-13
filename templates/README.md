# Leash policy templates

Starting-point spending policies for common agent shapes. A template
is **not** enforcement — the on-chain vault policy is. The owner still
chooses the agent address and the merchant allowlist; a template never
names merchants.

| Template | Per-tx cap | Daily cap | Expiry | Near-cap alert | For |
| --- | --- | --- | --- | --- | --- |
| `research` | 0.10 USDC | 5.00 USDC | 30 days | 80% | Pay-per-call data/research APIs |
| `trading` | 1.00 USDC | 25.00 USDC | 14 days | 75% | Higher-value market-data/signal APIs |
| `content` | 0.50 USDC | 10.00 USDC | 30 days | 80% | Image/audio generation, transcription |
| `kids-weekly` | 3.00 USDC | 3.00 USDC | 30 days | 80% | Human allowance: a child's weekly pocket money, parent-approved shops only |
| `employee-expenses` | 25.00 USDC | 50.00 USDC | 90 days | 75% | Human allowance: one employee's approved-vendor expenses |

Honest limits:

- Worst case with a leaked agent key is the **daily cap per UTC day**
  until expiry or revoke, payable only to allowlisted merchants. Pick
  caps you can afford to lose at that rate.
- `trading` caps API spend only. Leash does not place trades and the
  template is not trading advice.
- Human allowance templates use the same machinery as agent
  policies. No interest/yield is promised on idle funds
  (see `docs/BLEND-YIELD.md`).
- Amounts are sized for testnet demos and small per-call APIs; review
  them against your real per-call prices before any mainnet use
  (Leash is testnet-only today).

## Use

```js
import { loadTemplate, templateToPolicyParams } from "./templates/index.mjs";
import { clientFromConfig } from "./sdk/src/index.js";

const params = templateToPolicyParams(loadTemplate("research"), {
  agent: "G…agent",
  allowlist: ["G…merchant"],
});
const client = clientFromConfig();
const built = await client.buildSetPolicyTx({ owner: "G…owner", ...params });
// sign built.xdr with the owner's wallet, then client.submitWithSigner(...)
```

Or from the CLI: `leash templates` and `leash templates research`.

Tests: `node --test "templates/test/*.test.mjs"`
