# Blend yield on idle vault funds — research verdict (phase 9)

**Verdict: NOT integrated, and not provable as "yield on vault idle
funds" on testnet today. No yield is promised or displayed anywhere
in Leash.** This file records the evidence so the decision can be
revisited, instead of simulating/faking yield numbers.

Checked 2026-12-13 against public Blend docs/repos and live
Stellar testnet RPC reads (`https://soroban-testnet.stellar.org`,
ledger 6222504).

## What exists on testnet (verified)

- Blend v2 is deployed on Stellar testnet. Official addresses are
  maintained in `blend-capital/blend-utils` (`testnet.contracts.json`):
  pool factory `CDV6RX4CGPCOKGTBFS52V3LMWQGZN3LCQTXF5RVPOOCG4XVMHXQ4NTF6`,
  backstop `CBDVWXT433PRVTUNM56C3JREF3HIZHRBA64NB2C3B2UNCKIS65ZYCLZA`,
  pool "TestnetV2" `CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF`.
- On-chain reads confirmed: `poolFactory.is_pool(TestnetV2) == true`;
  pool config status `0` (active), oracle is Blend's mock oracle
  `CAZOKR2Y5E2OSWSIBRVZMJ47RUTQPIGVWSAQ2UISGAVC46XKPGDG5PKI`.
- `get_reserve_list()` returns exactly four reserves: native XLM,
  wETH, wBTC, and Blend's testnet USDC
  `CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU`
  ("BlendUSDC", symbol `USDC`, 7 decimals). The pool held
  24,062.2474488 BlendUSDC at check time, so the reserve has real
  testnet liquidity.
- A JS SDK exists (`@blend-capital/blend-sdk`); supply/withdraw go
  through the pool's `submit(from, spender, to, requests)` with
  `RequestType.Supply` / `Withdraw` (or SupplyCollateral variants).

## Why vault idle funds cannot earn Blend yield on testnet

1. **Asset mismatch (hard blocker).** The Leash demo vault holds
   Circle testnet USDC
   `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`.
   Calling `get_reserve(CircleUSDC)` on the Blend testnet pool
   returns `Error(Storage, MissingValue)` — it is **not a reserve**,
   and the pool's Circle-USDC balance is 0. Blend testnet lending
   uses BlendUSDC, a different asset with a different issuer.
   Supplying would first require swapping the vault's USDC into
   BlendUSDC (no reliable testnet market was found, and a swap is
   not "yield on idle funds" — it changes the asset agents pay with).
2. **No programmatic BlendUSDC faucet.** BlendUSDC comes from the
   faucet in the Blend testnet web app (testnet.blend.capital,
   wallet-connect + trustline, manual). The demo owner account has
   no BlendUSDC trustline/balance (token `balance` read reverts
   `Error(Contract, #13)`). We do not automate wallet-connect
   faucets, and a manually-fauceted personal supply/withdraw would
   prove Blend mechanics, not vault yield — so we did not present
   one as a Leash feature proof.
3. **The vault contract cannot call Blend.** Leash vault v4 (and the
   v5 scope: pay_agent, top-up, policy versions, team roles,
   reputation, refunds) has no supply/withdraw-to-Blend method and
   no accounting for funds held outside the vault
   (`available_balance`, escrow reserve, dead-man full-balance
   trigger all assume the token balance is in the vault). An owner
   withdrawing idle funds to supply personally would break agent
   payment liquidity and is not vault yield.
4. **Testnet reset risk.** Stellar testnet resets periodically
   (next reset was publicly scheduled for 2026-12-16), wiping
   Blend testnet deployments/positions. Any testnet yield figure
   would be meaningless anyway: rates are variable, utilization-
   driven, and testnet borrowers are not a real market.

Therefore: **no APY, earnings, or "yield" number appears in the
dashboard, README, SDK, or templates.** Human-allowance templates
explicitly say no interest/yield is promised.

## Mainnet path (when/if Leash goes mainnet)

On mainnet the asset mismatch disappears: Blend mainnet pools
(e.g. the Fixed XLM-USDC pool) list Circle USDC as a reserve, and
the Leash vault is token-generic. A safe integration would need,
in order:

1. Contract methods `supply_idle(amount)` / `withdraw_idle(amount)`
   (owner/multisig-only), calling Blend pool `submit` with the
   vault as `from`/`to`, plus accounting so supplied funds are
   excluded from `available_balance` but included in owner
   withdraw/dead-man paths (withdraw-from-Blend first).
2. A liquidity buffer rule: never supply below N days of agent
   caps; agent `pay` must never fail because funds are lent out
   (Blend withdraw can also be limited by pool utilization —
   supplied funds are not guaranteed instantly withdrawable).
3. Risk disclosure in UI: yield is variable and not guaranteed;
   supplied funds carry Blend pool/smart-contract/bad-debt risk
   (backstop mitigates, does not eliminate); show only realized,
   on-chain-verifiable amounts, never projected APY as a promise.
4. Fresh security review of the new external-call surface before
   any real funds move.

Until then, idle vault funds earn nothing, and Leash says so.
