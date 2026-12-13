// Leash owner-action core: shared by the browser owner console and the
// Node proof script (scripts/prove-owner-actions.mjs), so the exact code
// path the browser uses is what gets proven on testnet.
//
// Why this file exists (2026-12-13 deposit bug): the page loaded
// @stellar/stellar-sdk from esm.sh, which splits the SDK into dozens of
// separately-bundled modules. Class identity breaks across those copies
// and prepareTransaction died in Mises with "r.clone is not a function".
// The dashboard now ships the official single-file browser bundle
// same-origin (dashboard/vendor/stellar-sdk.min.js, pinned 17.5.0) and
// this core feature-detects the SDK shape before touching it.
(function (global) {
  "use strict";

  var DECIMALS = 7;
  var RPC_URL = "https://soroban-testnet.stellar.org";
  var OWNER_ONLY = { withdraw: true, set_policy: true, revoke: true };
  var ACTIONS = ["deposit", "withdraw", "set_policy", "revoke"];

  function friendlyError(message, detail) {
    var e = new Error(message);
    e.friendly = true;
    if (detail) e.detail = String(detail);
    return e;
  }

  // Parse a human amount into stroops (BigInt, 7 decimals).
  // Accepts Indonesian decimal comma ("0,10" -> 0.10), dot decimal
  // ("0.10"), and grouped forms ("1.000,50" / "1,000.50"). Rejects
  // empty, zero/negative, >7 decimal places, and junk — with a clear
  // message, before any signing prompt.
  function parseAmountToStroops(raw, label) {
    label = label || "Amount";
    var s = String(raw == null ? "" : raw).trim().replace(/\s+/g, "");
    if (!s) throw friendlyError(label + " is empty. Enter an amount, e.g. 5 or 0,10.");
    if (/^-/.test(s)) throw friendlyError(label + " must be more than zero.");
    var hasComma = s.indexOf(",") !== -1;
    var hasDot = s.indexOf(".") !== -1;
    var normalized;
    if (hasComma && hasDot) {
      // Last separator is the decimal separator; the other is grouping.
      if (s.lastIndexOf(",") > s.lastIndexOf(".")) normalized = s.replace(/\./g, "").replace(",", ".");
      else normalized = s.replace(/,/g, "");
    } else if (hasComma) {
      if ((s.match(/,/g) || []).length > 1)
        throw friendlyError(label + " looks invalid: \"" + raw + "\". Use e.g. 0,10 or 0.10.");
      normalized = s.replace(",", ".");
    } else {
      normalized = s;
    }
    if (!/^\d+(\.\d+)?$/.test(normalized))
      throw friendlyError(label + " looks invalid: \"" + raw + "\". Use digits with , or . for decimals, e.g. 0,10.");
    var parts = normalized.split(".");
    var frac = parts[1] || "";
    if (frac.length > DECIMALS)
      throw friendlyError(label + " has too many decimal places (max " + DECIMALS + " for USDC).");
    var stroops = BigInt(parts[0]) * 10000000n + BigInt((frac + "0000000").slice(0, DECIMALS) || "0");
    if (stroops <= 0n) throw friendlyError(label + " must be more than zero.");
    if (stroops > 1000000n * 10000000n)
      throw friendlyError(label + " is over the console safety limit of 1,000,000 USDC.");
    return stroops;
  }

  function fmtStroops(stroops) {
    var s = BigInt(stroops).toString().padStart(DECIMALS + 1, "0");
    var whole = s.slice(0, -DECIMALS);
    var frac = s.slice(-DECIMALS).replace(/0+$/, "");
    return frac ? whole + "." + frac : whole;
  }

  function assertAddress(value, label) {
    var a = String(value || "").trim();
    if (!/^G[A-Z2-7]{55}$/.test(a))
      throw friendlyError(label + " is not a valid Stellar address (starts with G, 56 characters).");
    return a;
  }

  function assertSdk(S) {
    var ok = S && typeof S.TransactionBuilder === "function" &&
      S.rpc && typeof S.rpc.Server === "function" &&
      typeof S.Contract === "function" && S.Address &&
      typeof S.Address.fromString === "function" &&
      typeof S.nativeToScVal === "function" && S.Networks && S.Networks.TESTNET;
    if (!ok)
      throw friendlyError(
        "The Stellar library did not load correctly. Reload the page and try again.",
        "SDK shape mismatch: " + (S ? Object.keys(S).slice(0, 12).join(",") : "missing"));
    return S;
  }

  // Validate everything up front; returns normalized inputs.
  // inputs: {amount, perTxCap, dailyCap, agent, allowlist} raw strings.
  function validateAction(action, inputs, walletAddress, ownerAddress) {
    if (ACTIONS.indexOf(action) === -1) throw friendlyError("Unknown action: " + action);
    assertAddress(walletAddress, "Connected wallet");
    if (OWNER_ONLY[action] && ownerAddress && walletAddress !== ownerAddress) {
      var names = { withdraw: "Withdraw", set_policy: "Set policy", revoke: "Revoke agent" };
      throw friendlyError(
        names[action] + " is owner-only, and this demo vault's owner is " +
        ownerAddress.slice(0, 6) + "…" + ownerAddress.slice(-4) +
        ". Your wallet (" + walletAddress.slice(0, 6) + "…" + walletAddress.slice(-4) +
        ") can Deposit, but cannot change policy, revoke, or withdraw from this vault.");
    }
    var out = { action: action };
    if (action === "deposit" || action === "withdraw")
      out.amountStroops = parseAmountToStroops(inputs.amount, "Deposit / withdraw amount");
    if (action === "set_policy" || action === "revoke")
      out.agent = assertAddress(inputs.agent, "Agent address");
    if (action === "set_policy") {
      out.perTxCapStroops = parseAmountToStroops(inputs.perTxCap, "Per-tx cap");
      out.dailyCapStroops = parseAmountToStroops(inputs.dailyCap, "Daily cap");
      if (out.perTxCapStroops > out.dailyCapStroops)
        throw friendlyError("Per-tx cap (" + fmtStroops(out.perTxCapStroops) +
          " USDC) cannot be higher than the daily cap (" + fmtStroops(out.dailyCapStroops) + " USDC).");
      var list = String(inputs.allowlist || "").split(",").map(function (x) { return x.trim(); }).filter(Boolean);
      if (!list.length)
        throw friendlyError("Merchant allowlist is empty. Add at least one merchant address.");
      out.allowlist = list.map(function (a, i) { return assertAddress(a, "Allowlist address " + (i + 1)); });
    }
    return out;
  }

  function buildArgs(S, v, walletAddress) {
    var addr = function (a) { return S.Address.fromString(a).toScVal(); };
    var i128 = function (n) { return S.nativeToScVal(BigInt(n), { type: "i128" }); };
    if (v.action === "deposit" || v.action === "withdraw")
      return [addr(walletAddress), i128(v.amountStroops)];
    if (v.action === "revoke") return [addr(v.agent)];
    return [
      addr(v.agent),
      i128(v.perTxCapStroops),
      i128(v.dailyCapStroops),
      S.nativeToScVal(BigInt(Math.floor(Date.now() / 1000) + 7 * 86400), { type: "u64" }),
      S.xdr.ScVal.scvVec(v.allowlist.map(addr)),
    ];
  }

  function mapChainError(action, err) {
    var raw = String((err && (err.message || err.error)) || err || "unknown error");
    if (/insufficient|balance.*(low|not enough)|#10\b|trustline/i.test(raw))
      return friendlyError(
        "Not enough testnet USDC (or no USDC trustline) in the connected wallet for this " +
        action.replace("_", " ") + ". Fund the wallet on testnet and try again.", raw);
    if (/auth|unauthorized|require_auth/i.test(raw))
      return friendlyError(
        "The contract rejected this: the connected wallet is not authorized for " +
        action.replace("_", " ") + " on this vault.", raw);
    return friendlyError(
      "The network rejected this " + action.replace("_", " ") +
      " during simulation, so nothing was signed or sent. Detail: " + raw.slice(0, 300), raw);
  }

  // Full flow: validate -> build -> simulate/prepare -> sign (callback)
  // -> submit -> poll until SUCCESS/FAILED. sign(xdr) must return the
  // signed XDR string (browser: Varial; proof script: demo owner key).
  async function executeOwnerAction(opts) {
    var S = assertSdk(opts.sdk);
    var v = validateAction(opts.action, opts.inputs || {}, opts.walletAddress, opts.ownerAddress);
    var rpc = opts.rpc || new S.rpc.Server(opts.rpcUrl || RPC_URL);
    var onStatus = opts.onStatus || function () {};
    onStatus("Preparing " + v.action.replace("_", " ") + "…");
    var account;
    try {
      account = await rpc.getAccount(opts.walletAddress);
    } catch (e) {
      throw friendlyError(
        "Could not load your account from Stellar testnet. Is the wallet funded on Testnet?", e && e.message);
    }
    var tx = new S.TransactionBuilder(account, {
      fee: "1000000", networkPassphrase: S.Networks.TESTNET,
    }).addOperation(new S.Contract(opts.vault).call(v.action, ...buildArgs(S, v, opts.walletAddress)))
      .setTimeout(120).build();
    var prepared;
    try {
      prepared = await rpc.prepareTransaction(tx);
    } catch (e) {
      throw mapChainError(v.action, e);
    }
    onStatus("Approve in Varial to sign…");
    var signedXdr = await opts.sign(prepared.toXDR());
    if (!signedXdr || typeof signedXdr !== "string")
      throw friendlyError("Varial returned no signed transaction. Nothing was sent.");
    onStatus("Submitting to testnet…");
    var sent = await rpc.sendTransaction(S.TransactionBuilder.fromXDR(signedXdr, S.Networks.TESTNET));
    if (sent.status === "ERROR")
      throw friendlyError("Submission failed on testnet. Nothing was charged.",
        JSON.stringify(sent).slice(0, 300));
    var hash = sent.hash;
    // Poll for final status (bounded).
    for (var i = 0; i < 30; i++) {
      var got = await rpc.getTransaction(hash).catch(function () { return null; });
      if (got && got.status === "SUCCESS") return { hash: hash, validated: v };
      if (got && got.status === "FAILED")
        throw friendlyError("Transaction failed on-chain (" + hash.slice(0, 8) +
          "…). No funds moved.", got.resultXdr || "");
      await new Promise(function (r) { setTimeout(r, 2000); });
    }
    return { hash: hash, validated: v, pending: true };
  }

  var api = {
    DECIMALS: DECIMALS, RPC_URL: RPC_URL, ACTIONS: ACTIONS,
    parseAmountToStroops: parseAmountToStroops, fmtStroops: fmtStroops,
    assertAddress: assertAddress, assertSdk: assertSdk,
    validateAction: validateAction, buildArgs: buildArgs,
    executeOwnerAction: executeOwnerAction, friendlyError: friendlyError,
  };
  global.LeashOwnerCore = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
