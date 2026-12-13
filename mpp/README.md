# Leash MPP rail (isolated package) — status: pinned, proof pending

Machine Payments Protocol (MPP) charge acceptance for the Leash
merchant, kept in an **isolated package** because of a hard dependency
pin:

| Package | Pin | Why |
|---|---|---|
| `@stellar/mpp` | `0.7.1` | latest published; peer-requires stellar-sdk `^15.1.0` |
| `mppx` | `0.6.31` | satisfies `@stellar/mpp` peer `^0.6.29` |
| `@stellar/stellar-sdk` | `15.1.0` | `@stellar/mpp@0.7.1` is reported broken with SDK 17 (`prepared.toEnvelope(...).v1 is not a function`); Leash core stays on SDK 17 |
| `viem` | `2.51.0` | newer viem peer-requires `mppx>=0.17.0`, which conflicts with the pin above; 2.51.0 resolves cleanly |

This directory is deliberately **not** an npm workspace of the root
package, so the SDK 15 tree never hoists into Leash core. Install with
`npm install` inside `mpp/` only. CI does not install this package yet.

## Honest status (2026-12-13)

- Research verdict (see `../MPP-ASSET-RESEARCH.md`): stock MPP charge
  **acceptance** by the merchant is feasible on testnet with the pins
  above; a vault-enforced payment to an external MPP endpoint is
  **not** stock-feasible (MPP charge expects a SEP-41 `transfer`
  signed by the paying keypair; no custom-signer / vault hook is
  documented). We do not claim vault-capped MPP payments.
- The pinned dependency tree installs cleanly (133 packages,
  2026-12-13). Running the newly installed MPP code to produce the
  testnet settlement proof was paused by an execution-risk security
  check in our build environment and awaits explicit owner approval
  to execute the new third-party packages. Until that proof exists,
  the merchant's live rails are x402 exact + Leash vault; MPP is
  **not** claimed as live anywhere in this repo.

## Planned proof (once approved)

1. Merchant route gated with `stellar.charge({ recipient: merchant,
   currency: USDC SAC testnet, network: "stellar:testnet", store })`
   from `@stellar/mpp/charge/server` + `mppx`.
2. Client pays with a normal funded testnet wallet via
   `@stellar/mpp/charge/client` (pull mode: server verifies and
   broadcasts; no facilitator).
3. Evidence: unpaid request → `402` + `WWW-Authenticate: Payment …`;
   paid request → `200` + receipt with settlement tx hash.
4. Scoped claim afterwards: "merchant accepts x402 + Leash vault +
   MPP rails; Leash policy enforcement applies to the vault rail."
