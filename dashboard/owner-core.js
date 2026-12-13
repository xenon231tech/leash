// Leash owner-action core: shared by the browser owner console and the
// Node proof scripts (scripts/prove-owner-actions.mjs,
// scripts/prove-create-vault.mjs), so the exact code path the browser
// uses is what gets proven on testnet.
//
// Why this file exists (2026-12-13 deposit bug): the page loaded
// @stellar/stellar-sdk from esm.sh, which splits the SDK into dozens of
// separately-bundled modules. Class identity breaks across those copies
// and prepareTransaction died in Mises with "r.clone is not a function".
// The dashboard now ships the official single-file browser bundle
// same-origin (dashboard/vendor/stellar-sdk.min.js, pinned 17.5.0) and
// this core feature-detects the SDK shape before touching it.
//
// Phase 7 (vault v3): create_vault (deploy your own vault from the
// uploaded v3 WASM), set_policy_v3 (approval threshold, office hours
// UTC, per-category daily caps), approve_payment / reject_payment
// (owner approval inbox), set_merchant_category. Plus a context guard:
// depositing into the shared DEMO vault is blocked for non-owners
// pre-sign (funds there are not withdrawable by a visitor) — create
// your own vault instead. The demo owner key is unaffected.
(function (global) {
  "use strict";

  var DECIMALS = 7;
  var RPC_URL = "https://soroban-testnet.stellar.org";
  // Demo vault v5 (deployment-v5.json). The EURC vault still runs v2
  // and is read-only in the dashboard. Keep in sync with the swap
  // point in dashboard/api/_leash.js.
  var DEMO_VAULT = "CAJCXQB7T7GEUB7FHG36JEVVQJAJJSVD3U7OMFL6QQJ4MTT2TA5WLGII";
  var VAULT_WASM_HASH = "4e2d20ed7b5e73b13b5f317561091a6fff38707c07e3328bb6aef6f2c8b424e6";
  var USDC_CONTRACT = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
  var OWNER_ONLY = {
    withdraw: true, set_policy: true, set_policy_v3: true, revoke: true,
    approve_payment: true, reject_payment: true, set_merchant_category: true,
    set_freeze_config: true, unfreeze: true, set_oracle: true, set_usd_caps: true,
    set_multisig: true, set_deadman: true, heartbeat: true,
    create_subscription: true, cancel_subscription: true,
    escrow_release: true, escrow_refund: true, create_budget_link: true,
    // v5 owner-only (phase 9). execute_topup / request_refund /
    // cancel_refund / pay_agent are intentionally not owner-only here:
    // the contract enforces who may call them, and validateAction adds
    // a clear pre-sign guard for pay_agent.
    set_topup: true, cancel_topup: true, set_role: true,
    set_merchant_reputation: true, set_min_reputation: true,
    approve_topup_allowance: true,
    // rollback_policy: owner OR Admin (guarded in validateAction via
    // context.callerRole). approve/reject_refund: the MERCHANT signs.
    // pay_agent: the sending agent signs. request_refund: owner/agent.
  };
  var V5_ACTIONS = ["pay_agent", "set_topup", "cancel_topup", "execute_topup",
    "rollback_policy", "set_role", "set_merchant_reputation",
    "set_min_reputation", "request_refund", "approve_refund", "approve_topup_allowance",
    "reject_refund", "cancel_refund"];
  var ROLES = ["Admin", "Watcher", "Viewer", "None"];
  var ACTIONS = ["deposit", "withdraw", "set_policy", "set_policy_v3", "revoke",
    "create_vault", "approve_payment", "reject_payment", "set_merchant_category",
    "set_freeze_config", "unfreeze", "set_oracle", "set_usd_caps", "set_multisig",
    "set_deadman", "heartbeat", "create_subscription", "execute_subscription",
    "cancel_subscription", "escrow_hold", "escrow_release", "escrow_refund",
    "create_budget_link", "redeem_budget_link",
    "pay_agent", "set_topup", "cancel_topup", "execute_topup", "rollback_policy",
    "set_role", "set_merchant_reputation", "set_min_reputation",
    "request_refund", "approve_refund", "reject_refund", "cancel_refund",
    "approve_topup_allowance"];
  var ACTION_LABELS = {
    deposit: "Deposit", withdraw: "Withdraw", set_policy: "Set policy",
    set_policy_v3: "Set policy", revoke: "Revoke agent",
    create_vault: "Create my vault", approve_payment: "Approve payment",
    reject_payment: "Reject payment", set_merchant_category: "Set merchant category",
    set_freeze_config: "Set auto-freeze", unfreeze: "Unfreeze agent",
    set_oracle: "Set oracle", set_usd_caps: "Set USD caps",
    set_multisig: "Set multi-sig", set_deadman: "Set dead-man switch",
    heartbeat: "Owner heartbeat", create_subscription: "Create subscription",
    execute_subscription: "Execute subscription",
    cancel_subscription: "Cancel subscription", escrow_hold: "Hold escrow",
    escrow_release: "Release escrow", escrow_refund: "Refund escrow",
    create_budget_link: "Create budget link",
    redeem_budget_link: "Redeem budget link",
    pay_agent: "Pay agent", set_topup: "Set auto top-up",
    cancel_topup: "Turn off auto top-up",
    execute_topup: "Execute top-up", rollback_policy: "Roll back policy",
    set_role: "Set team role",
    set_merchant_reputation: "Set merchant reputation",
    set_min_reputation: "Set minimum reputation",
    request_refund: "Request refund", approve_refund: "Approve refund",
    reject_refund: "Reject refund", cancel_refund: "Cancel refund",
    approve_topup_allowance: "Allow top-up pulls",
  };
  var CATEGORY_RE = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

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
  // message, before any signing prompt. opts.allowZero permits 0
  // (approval threshold: 0 = disabled).
  function parseAmountToStroops(raw, label, opts) {
    label = label || "Amount";
    var allowZero = Boolean(opts && opts.allowZero);
    var s = String(raw == null ? "" : raw).trim().replace(/\s+/g, "");
    if (!s) {
      if (allowZero) return 0n;
      throw friendlyError(label + " is empty. Enter an amount, e.g. 5 or 0,10.");
    }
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
    if (stroops <= 0n && !allowZero) throw friendlyError(label + " must be more than zero.");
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

  function assertContractId(value, label) {
    var a = String(value || "").trim();
    if (!/^C[A-Z2-7]{55}$/.test(a))
      throw friendlyError(label + " is not a valid Stellar contract id (starts with C, 56 characters).");
    return a;
  }

  function assertCategory(value, label) {
    var c = String(value == null ? "" : value).trim();
    if (!CATEGORY_RE.test(c))
      throw friendlyError((label || "Category") + " \"" + c + "\" is invalid. Use 1-32 letters, " +
        "digits or underscore, starting with a letter (e.g. api, data_feeds).");
    return c;
  }

  function parseHour(raw, label) {
    var s = String(raw == null ? "" : raw).trim();
    if (!/^\d{1,2}$/.test(s) || Number(s) > 23)
      throw friendlyError(label + " must be a UTC hour from 0 to 23 (got \"" + raw + "\").");
    return Number(s);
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

  // Category caps input: array of {category, cap} rows (browser UI) or
  // a string like "api:1, data:0,50" — note the comma is also the
  // decimal separator, so string form splits on ";" or newlines when
  // present, else on commas that are followed by a category name.
  function parseCategoryCaps(raw, dailyCapStroops) {
    var rows = [];
    if (Array.isArray(raw)) {
      rows = raw.filter(function (r) {
        return r && (String(r.category || "").trim() || String(r.cap == null ? "" : r.cap).trim());
      }).map(function (r) { return { category: r.category, cap: r.cap }; });
    } else if (typeof raw === "string" && raw.trim()) {
      rows = raw.split(/[;\n]+/).map(function (part) {
        var idx = part.lastIndexOf(":");
        if (idx === -1)
          throw friendlyError("Category cap \"" + part.trim() + "\" needs the form category:amount, e.g. api:1,00.");
        return { category: part.slice(0, idx), cap: part.slice(idx + 1) };
      });
    }
    var seen = {};
    return rows.map(function (r) {
      var category = assertCategory(r.category, "Category cap category");
      if (seen[category])
        throw friendlyError("Category \"" + category + "\" appears twice. Keep one daily cap per category.");
      seen[category] = true;
      var cap = parseAmountToStroops(r.cap, "Daily cap for category \"" + category + "\"");
      if (dailyCapStroops != null && cap > dailyCapStroops)
        throw friendlyError("Category \"" + category + "\" cap (" + fmtStroops(cap) +
          " USDC/day) cannot be higher than the agent's daily cap (" + fmtStroops(dailyCapStroops) + " USDC).");
      return { category: category, dailyCapStroops: cap };
    });
  }

  // Validate everything up front; returns normalized inputs.
  // inputs: {amount, perTxCap, dailyCap, agent, allowlist,
  //   approvalThreshold, hoursEnabled, startHour, endHour,
  //   categoryCaps, merchant, category, pendingId, expiryDays,
  //   wasmHash, tokenContract} raw values.
  // context (optional): {isDemoVault: bool} — when true, a non-owner
  // deposit is blocked pre-sign (shared demo funds are not
  // withdrawable by a visitor; the demo owner is unaffected).
  function validateAction(action, inputs, walletAddress, ownerAddress, context) {
    inputs = inputs || {};
    if (ACTIONS.indexOf(action) === -1) throw friendlyError("Unknown action: " + action);
    assertAddress(walletAddress, "Connected wallet");
    var isOwner = ownerAddress && walletAddress === ownerAddress;
    if (action === "deposit" && context && context.isDemoVault && ownerAddress && !isOwner) {
      throw friendlyError(
        "Deposit blocked: this is the shared demo vault. Anything you deposit here " +
        "belongs to the demo pool and you could not withdraw it again — only the " +
        "demo owner (" + ownerAddress.slice(0, 6) + "…" + ownerAddress.slice(-4) +
        ") can. Use \"Create my vault\" below to get your own vault, then deposit there.");
    }
    if (OWNER_ONLY[action] && ownerAddress && !isOwner) {
      throw friendlyError(
        ACTION_LABELS[action] + " is owner-only, and this vault's owner is " +
        ownerAddress.slice(0, 6) + "…" + ownerAddress.slice(-4) +
        ". Your wallet (" + walletAddress.slice(0, 6) + "…" + walletAddress.slice(-4) +
        ") cannot change policy, revoke, approve, or withdraw from this vault. " +
        "Create your own vault to run these actions as its owner.");
    }
    var out = { action: action };
    if (action === "deposit" || action === "withdraw")
      out.amountStroops = parseAmountToStroops(inputs.amount, "Deposit / withdraw amount");
    if (action === "create_vault") {
      var hash = String(inputs.wasmHash || VAULT_WASM_HASH).trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(hash))
        throw friendlyError("Vault WASM hash is invalid (expected 64 hex characters).");
      out.wasmHash = hash;
      out.tokenContract = assertContractId(inputs.tokenContract || USDC_CONTRACT, "Token contract");
      out.owner = walletAddress;
    }
    if (action === "approve_payment" || action === "reject_payment") {
      var id = String(inputs.pendingId == null ? "" : inputs.pendingId).trim();
      if (!/^\d+$/.test(id) || BigInt(id) <= 0n)
        throw friendlyError("Pending payment id must be a positive whole number (got \"" + inputs.pendingId + "\").");
      out.pendingId = BigInt(id);
    }
    if (action === "set_merchant_category") {
      out.merchant = assertAddress(inputs.merchant, "Merchant address");
      var cat = String(inputs.category == null ? "" : inputs.category).trim();
      out.category = cat ? assertCategory(cat, "Merchant category") : null;
    }
    if (action === "set_policy" || action === "set_policy_v3" || action === "revoke")
      out.agent = assertAddress(inputs.agent, "Agent address");
    if (action === "set_policy" || action === "set_policy_v3") {
      out.perTxCapStroops = parseAmountToStroops(inputs.perTxCap, "Per-tx cap");
      out.dailyCapStroops = parseAmountToStroops(inputs.dailyCap, "Daily cap");
      if (out.perTxCapStroops > out.dailyCapStroops)
        throw friendlyError("Per-tx cap (" + fmtStroops(out.perTxCapStroops) +
          " USDC) cannot be higher than the daily cap (" + fmtStroops(out.dailyCapStroops) + " USDC).");
      var list = String(inputs.allowlist || "").split(",").map(function (x) { return x.trim(); }).filter(Boolean);
      if (!list.length)
        throw friendlyError("Merchant allowlist is empty. Add at least one merchant address.");
      out.allowlist = list.map(function (a, i) { return assertAddress(a, "Allowlist address " + (i + 1)); });
      var days = inputs.expiryDays == null || inputs.expiryDays === "" ? 7 : Number(inputs.expiryDays);
      if (!Number.isInteger(days) || days < 1 || days > 365)
        throw friendlyError("Policy expiry must be a whole number of days from 1 to 365.");
      out.expiryDays = days;
      out.expirySecs = Math.floor(Date.now() / 1000) + days * 86400;
    }
    if (action === "set_policy_v3") {
      out.approvalThresholdStroops = parseAmountToStroops(
        inputs.approvalThreshold, "Approval threshold", { allowZero: true });
      if (out.approvalThresholdStroops > 0n &&
          out.approvalThresholdStroops >= out.perTxCapStroops)
        throw friendlyError("Approval threshold (" + fmtStroops(out.approvalThresholdStroops) +
          " USDC) must be below the per-tx cap (" + fmtStroops(out.perTxCapStroops) +
          " USDC), or 0 to disable owner approval. Payments above the threshold " +
          "wait in your approval inbox instead of paying instantly.");
      out.hoursEnabled = Boolean(inputs.hoursEnabled);
      out.startHour = out.hoursEnabled ? parseHour(inputs.startHour, "Office-hours start") : 0;
      out.endHour = out.hoursEnabled ? parseHour(inputs.endHour, "Office-hours end") : 0;
      if (out.hoursEnabled && out.startHour === out.endHour)
        throw friendlyError("Office-hours start and end are both " + out.startHour +
          ":00 UTC. Pick a real window (start after end wraps past midnight), " +
          "or turn office hours off for 24-hour access.");
      out.categoryCaps = parseCategoryCaps(inputs.categoryCaps, out.dailyCapStroops);
    }
    // ---- v4 ----
    var posInt = function (raw, label, max) {
      var n = Number(raw);
      if (!Number.isInteger(n) || n < 0 || (max && n > max))
        throw friendlyError(label + " must be a whole number" + (max ? " from 0 to " + max : "") + ".");
      return n;
    };
    if (["set_freeze_config","unfreeze","set_usd_caps","create_subscription","escrow_hold","create_budget_link"].indexOf(action) !== -1)
      out.agent = assertAddress(inputs.agent, "Agent address");
    if (action === "set_freeze_config") {
      out.maxCount = posInt(inputs.maxCount, "Freeze max payments", 1000);
      out.windowSecs = posInt(inputs.windowSecs, "Freeze window seconds");
      out.freezeSecs = posInt(inputs.freezeSecs, "Freeze duration seconds");
      if (out.maxCount > 0 && (!out.windowSecs || !out.freezeSecs))
        throw friendlyError("Freeze window and duration must be above zero when auto-freeze is on.");
    }
    if (action === "set_oracle") {
      out.oracle = inputs.oracle ? assertContractId(inputs.oracle, "Oracle contract") : null;
      out.asset = assertCategory(inputs.asset || "USDC", "Oracle asset");
    }
    if (action === "set_usd_caps") {
      out.perTxUsdStroops = parseAmountToStroops(inputs.perTxUsd, "Per-tx USD cap", { allowZero: true });
      out.dailyUsdStroops = parseAmountToStroops(inputs.dailyUsd, "Daily USD cap", { allowZero: true });
    }
    if (action === "set_multisig") {
      var signers = String(inputs.signers || "").split(",").map(function (x) { return x.trim(); }).filter(Boolean);
      out.signers = signers.map(function (a, i) { return assertAddress(a, "Co-signer " + (i + 1)); });
      out.threshold = out.signers.length; // N-of-N co-signers
    }
    if (action === "set_deadman") {
      out.backup = inputs.backup ? assertAddress(inputs.backup, "Backup address") : null;
      out.inactivitySecs = posInt(inputs.inactivitySecs || 0, "Inactivity seconds");
      if (out.backup && out.inactivitySecs < 60)
        throw friendlyError("Dead-man inactivity must be at least 60 seconds.");
    }
    if (action === "create_subscription" || action === "escrow_hold" || action === "create_budget_link") {
      out.merchant = assertAddress(inputs.merchant, "Merchant address");
      out.amountStroops = parseAmountToStroops(inputs.amount, "Amount");
    }
    if (action === "create_subscription") {
      out.intervalSecs = posInt(inputs.intervalSecs, "Subscription interval seconds");
      if (out.intervalSecs < 60) throw friendlyError("Subscription interval must be at least 60 seconds.");
      out.firstDue = Math.floor(Date.now() / 1000);
      out.expirySecs = out.firstDue + 30 * 86400;
    }
    if (action === "escrow_hold") {
      out.releaseAfter = Math.floor(Date.now() / 1000) + posInt(inputs.releaseAfterSecs || 600, "Release after seconds");
      out.expirySecs = out.releaseAfter + 3600;
    }
    if (["execute_subscription","cancel_subscription","escrow_release","escrow_refund","redeem_budget_link"].indexOf(action) !== -1) {
      var idRaw = String(inputs.id == null ? "" : inputs.id).trim();
      if (!/^\d+$/.test(idRaw) || BigInt(idRaw) <= 0n)
        throw friendlyError("Id must be a positive whole number.");
      out.id = BigInt(idRaw);
    }
    if (action === "create_budget_link") {
      var hashHex = String(inputs.codeHashHex || "").trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(hashHex))
        throw friendlyError("Budget link code hash must be 64 hex characters (SHA-256 of the secret code).");
      out.codeHashHex = hashHex;
      out.expirySecs = Math.floor(Date.now() / 1000) + posInt(inputs.expirySecs || 3600, "Link expiry seconds");
    }
    if (action === "redeem_budget_link") {
      out.secret = String(inputs.secret || "");
      if (!out.secret) throw friendlyError("Enter the budget link secret code.");
    }
    // ---- v5 (phase 9) ----
    // Contract v5 signatures (confirmed from contract source by
    // sibling C, 13 Dec; pay_agent still assumed — confirm on deploy):
    //   pay_agent(from_agent, to_agent, amount)   [assumed]
    //   set_topup(amount, interval_secs, first_due, max_total)
    //   cancel_topup() / execute_topup() / get_topup()
    //   rollback_policy(caller, agent, version)
    //   set_role(address, role: Admin|Watcher|Viewer|None) enum Vec[Symbol]
    //   set_merchant_reputation(merchant, score 0-100, flagged)
    //   set_min_reputation(score 0-100)
    //   request_refund(caller, agent, merchant, amount, ref_hash BytesN32)
    //   approve_refund(id) / reject_refund(id) / cancel_refund(caller, id)
    //   get_pending_refunds()
    var score = function (raw, label) {
      var n = Number(raw);
      if (!Number.isInteger(n) || n < 0 || n > 100)
        throw friendlyError(label + " must be a whole number from 0 to 100 (got \"" + raw + "\").");
      return n;
    };
    if (action === "pay_agent") {
      out.agent = assertAddress(inputs.agent, "Sending agent address");
      out.toAgent = assertAddress(inputs.toAgent, "Receiving agent address");
      if (out.agent === out.toAgent)
        throw friendlyError("Sending and receiving agent are the same address. Pick two different agents.");
      out.amountStroops = parseAmountToStroops(inputs.amount, "Agent-to-agent amount");
      if (walletAddress !== out.agent)
        throw friendlyError(
          "Agent-to-agent payment must be signed by the sending robot itself (" +
          out.agent.slice(0, 6) + "…" + out.agent.slice(-4) +
          ") — even the owner cannot sign for it. Your wallet (" +
          walletAddress.slice(0, 6) + "…" + walletAddress.slice(-4) +
          ") is not the sending robot, so this would be rejected. Connect the " +
          "sending robot's wallet in Varial. The receiving robot must also have " +
          "a policy and be on the sender's approved list.");
    }
    if (action === "set_topup") {
      out.amountStroops = parseAmountToStroops(inputs.amount, "Top-up amount");
      out.intervalSecs = posInt(inputs.intervalSecs || 0, "Top-up interval seconds");
      if (out.intervalSecs < 60)
        throw friendlyError("Top-up interval must be at least 60 seconds.");
      out.maxTotalStroops = parseAmountToStroops(inputs.maxTotal,
        "Top-up maximum total (safety cap for the whole plan)", { allowZero: true });
      if (out.maxTotalStroops > 0n && out.maxTotalStroops < out.amountStroops)
        throw friendlyError("Top-up maximum total (" + fmtStroops(out.maxTotalStroops) +
          " USDC) is less than one top-up (" + fmtStroops(out.amountStroops) +
          " USDC). Raise the maximum or lower the amount.");
      // First top-up is due immediately unless a future time is given.
      out.firstDue = inputs.firstDue ? posInt(inputs.firstDue, "First top-up time")
        : Math.floor(Date.now() / 1000);
    }
    if (action === "rollback_policy") {
      if (!isOwner && !(context && context.callerRole === "Admin"))
        throw friendlyError(
          "Restoring an old version of the rules needs the box owner or a team " +
          "Admin. Your wallet is neither for this box, so this would be rejected.");
      out.agent = assertAddress(inputs.agent, "Agent address");
      var ver = String(inputs.version == null ? "" : inputs.version).trim();
      if (!/^\d+$/.test(ver) || BigInt(ver) <= 0n)
        throw friendlyError("Policy version must be a positive whole number (got \"" + inputs.version + "\").");
      out.version = BigInt(ver);
    }
    if (action === "set_role") {
      out.roleAddress = assertAddress(inputs.roleAddress, "Team member address");
      out.role = String(inputs.role || "").trim();
      if (ROLES.indexOf(out.role) === -1)
        throw friendlyError("Role must be Admin, Watcher, Viewer, or None (got \"" + inputs.role + "\").");
      if (ownerAddress && out.roleAddress === ownerAddress && out.role !== "Admin")
        throw friendlyError("That address is the vault owner. The owner keeps full control; " +
          "team roles are for other addresses.");
    }
    if (action === "set_merchant_reputation") {
      out.merchant = assertAddress(inputs.merchant, "Merchant address");
      out.score = score(inputs.score, "Reputation score");
      out.flagged = Boolean(inputs.flagged);
    }
    if (action === "set_min_reputation")
      out.score = score(inputs.score, "Minimum reputation");
    if (action === "request_refund") {
      out.agent = assertAddress(inputs.agent, "Agent address");
      if (!isOwner && walletAddress !== out.agent)
        throw friendlyError(
          "A refund can be requested by the box owner or by the robot that paid. " +
          "Your wallet is neither, so this would be rejected.");
      out.merchant = assertAddress(inputs.merchant, "Merchant address");
      out.amountStroops = parseAmountToStroops(inputs.amount, "Refund amount");
      var refHex = String(inputs.refHashHex || "").trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(refHex))
        throw friendlyError("Refund reference must be 64 hex characters " +
          "(the original payment's transaction hash works). Leave it empty in " +
          "the console and one is generated for you.");
      out.refHashHex = refHex;
    }
    if (action === "approve_topup_allowance") {
      out.amountStroops = parseAmountToStroops(inputs.amount,
        "Top-up pull allowance (total the box may pull from your wallet)");
      out.spender = assertContractId(inputs.spender, "Vault contract id");
      out.tokenContract = assertContractId(inputs.tokenContract || USDC_CONTRACT, "Token contract");
      var exp = Number(inputs.expirationLedger);
      if (!Number.isInteger(exp) || exp <= 0)
        throw friendlyError("Allowance expiry ledger is missing. Reload the page so live state can supply it.");
      out.expirationLedger = exp;
    }
    if (["approve_refund", "reject_refund", "cancel_refund"].indexOf(action) !== -1) {
      var rid = String(inputs.id == null ? "" : inputs.id).trim();
      if (!/^\d+$/.test(rid) || BigInt(rid) <= 0n)
        throw friendlyError("Refund request id must be a positive whole number.");
      out.id = BigInt(rid);
    }
    return out;
  }

  function hexToBytes(hex) {
    var bytes = new Uint8Array(hex.length / 2);
    for (var i = 0; i < bytes.length; i++)
      bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    return bytes;
  }

  function buildArgs(S, v, walletAddress) {
    var addr = function (a) { return S.Address.fromString(a).toScVal(); };
    var i128 = function (n) { return S.nativeToScVal(BigInt(n), { type: "i128" }); };
    var u64 = function (n) { return S.nativeToScVal(BigInt(n), { type: "u64" }); };
    var symbol = function (s) { return S.nativeToScVal(s, { type: "symbol" }); };
    if (v.action === "deposit" || v.action === "withdraw")
      return [addr(walletAddress), i128(v.amountStroops)];
    if (v.action === "revoke") return [addr(v.agent)];
    if (v.action === "approve_payment" || v.action === "reject_payment")
      return [u64(v.pendingId)];
    if (v.action === "set_merchant_category")
      // Option<Symbol>: None is scvVoid, Some is the symbol itself.
      return [addr(v.merchant), v.category ? symbol(v.category) : S.xdr.ScVal.scvVoid()];
    var u32 = function (n) { return S.nativeToScVal(n, { type: "u32" }); };
    if (v.action === "set_freeze_config") return [addr(v.agent), u32(v.maxCount), u64(v.windowSecs), u64(v.freezeSecs)];
    if (v.action === "unfreeze") return [addr(v.agent)];
    if (v.action === "set_oracle") return [v.oracle ? addr(v.oracle) : S.xdr.ScVal.scvVoid(), symbol(v.asset)];
    if (v.action === "set_usd_caps") return [addr(v.agent), i128(v.perTxUsdStroops), i128(v.dailyUsdStroops)];
    if (v.action === "set_multisig") return [S.xdr.ScVal.scvVec(v.signers.map(addr)), u32(v.threshold)];
    if (v.action === "set_deadman") return [v.backup ? addr(v.backup) : S.xdr.ScVal.scvVoid(), u64(v.inactivitySecs)];
    if (v.action === "heartbeat") return [];
    if (v.action === "create_subscription") return [addr(v.agent), addr(v.merchant), i128(v.amountStroops), u64(v.intervalSecs), u64(v.firstDue), u64(v.expirySecs)];
    if (v.action === "execute_subscription" || v.action === "cancel_subscription" || v.action === "escrow_release" || v.action === "escrow_refund") return [u64(v.id)];
    if (v.action === "escrow_hold") return [addr(v.agent), addr(v.merchant), i128(v.amountStroops), u64(v.releaseAfter), u64(v.expirySecs)];
    if (v.action === "create_budget_link") return [addr(v.agent), addr(v.merchant), i128(v.amountStroops), u64(v.expirySecs), S.xdr.ScVal.scvBytes(hexToBytes(v.codeHashHex))];
    if (v.action === "redeem_budget_link") return [u64(v.id), S.xdr.ScVal.scvBytes(new TextEncoder().encode(v.secret))];
    if (v.action === "approve_topup_allowance") return [
      addr(walletAddress), addr(v.spender), i128(v.amountStroops), u32(v.expirationLedger)];
    if (v.action === "pay_agent") return [addr(v.agent), addr(v.toAgent), i128(v.amountStroops)];
    if (v.action === "set_topup") return [
      i128(v.amountStroops), u64(v.intervalSecs), u64(v.firstDue),
      i128(v.maxTotalStroops)];
    if (v.action === "cancel_topup" || v.action === "execute_topup") return [];
    if (v.action === "rollback_policy") return [addr(walletAddress), addr(v.agent), u64(v.version)];
    if (v.action === "set_role")
      // Soroban unit-variant enum: ScVec([Symbol("Admin")]) etc.
      return [addr(v.roleAddress), S.xdr.ScVal.scvVec([symbol(v.role)])];
    if (v.action === "set_merchant_reputation") return [
      addr(v.merchant), u32(v.score), S.nativeToScVal(v.flagged, { type: "bool" })];
    if (v.action === "set_min_reputation") return [u32(v.score)];
    if (v.action === "request_refund") return [
      addr(walletAddress), addr(v.agent), addr(v.merchant),
      i128(v.amountStroops), S.xdr.ScVal.scvBytes(hexToBytes(v.refHashHex))];
    if (v.action === "cancel_refund") return [addr(walletAddress), u64(v.id)];
    if (v.action === "approve_refund" || v.action === "reject_refund") return [u64(v.id)];
    if (v.action === "set_policy_v3") {
      return [
        addr(v.agent),
        i128(v.perTxCapStroops),
        i128(v.dailyCapStroops),
        u64(v.expirySecs),
        S.xdr.ScVal.scvVec(v.allowlist.map(addr)),
        i128(v.approvalThresholdStroops),
        S.nativeToScVal(v.hoursEnabled, { type: "bool" }),
        S.nativeToScVal(v.startHour, { type: "u32" }),
        S.nativeToScVal(v.endHour, { type: "u32" }),
        S.xdr.ScVal.scvVec(v.categoryCaps.map(function (c) {
          // CategoryCap struct = ScMap, keys sorted: category, daily_cap.
          return S.xdr.ScVal.scvMap([
            new S.xdr.ScMapEntry({ key: symbol("category"), val: symbol(c.category) }),
            new S.xdr.ScMapEntry({ key: symbol("daily_cap"), val: i128(c.dailyCapStroops) }),
          ]);
        })),
      ];
    }
    // set_policy (legacy v2 signature, still valid on v3)
    return [
      addr(v.agent),
      i128(v.perTxCapStroops),
      i128(v.dailyCapStroops),
      u64(v.expirySecs),
      S.xdr.ScVal.scvVec(v.allowlist.map(addr)),
    ];
  }

  function buildOperation(S, v, walletAddress, vault) {
    if (v.action === "create_vault") {
      if (!S.Operation || typeof S.Operation.createCustomContract !== "function")
        throw friendlyError("The Stellar library cannot deploy contracts. Reload the page and try again.");
      return S.Operation.createCustomContract({
        address: S.Address.fromString(walletAddress),
        wasmHash: hexToBytes(v.wasmHash),
        constructorArgs: [
          S.Address.fromString(walletAddress).toScVal(),
          S.Address.fromString(v.tokenContract).toScVal(),
        ],
      });
    }
    if (v.action === "approve_topup_allowance")
      // SAC approve(from, spender, amount, expiration_ledger) on the
      // token contract — lets execute_topup pull from the owner.
      return new S.Contract(v.tokenContract).call("approve", ...buildArgs(S, v, walletAddress));
    return new S.Contract(vault).call(v.action, ...buildArgs(S, v, walletAddress));
  }

  var CONTRACT_ERRORS = {
    13: "This payment is above the agent's approval threshold, so it cannot pay directly — the agent must request it and the owner approves it in the approval inbox.",
    14: "This payment is at or below the approval threshold, so no approval is needed — the agent can pay directly.",
    15: "Outside the agent's office-hours window (UTC), so the contract refused this payment.",
    16: "This payment would exceed the agent's daily cap for the merchant's category.",
    17: "The agent has category caps but this merchant has no category yet. Set the merchant's category first.",
    18: "That pending payment no longer exists on-chain.",
    19: "That pending payment was already approved, rejected, cancelled, or expired.",
    20: "That pending payment expired before approval. Ask the agent to request it again.",
    22: "Too many pending approval requests. Approve or reject some first.",
    24: "This agent is auto-frozen by its velocity rule. The owner can unfreeze it in the console.",
    25: "This payment exceeds the agent's USD cap at the current oracle price.",
    26: "The price oracle data is stale, so USD-capped payments are paused (fail-closed).",
    27: "The price oracle is unavailable, so USD-capped payments are paused (fail-closed).",
    28: "The dead-man switch is not due yet — the owner heartbeat is still fresh.",
    31: "That subscription is not due yet.",
    34: "That escrow is no longer held (already released or refunded).",
    37: "That budget link was already redeemed. Links work once only.",
    38: "That budget link has expired.",
    39: "That budget link code is wrong.",
  };

  function mapChainError(action, err) {
    var raw = String((err && (err.message || err.error)) || err || "unknown error");
    var m = raw.match(/Error\(Contract, #(\d+)\)/);
    if (m && CONTRACT_ERRORS[Number(m[1])])
      return friendlyError(CONTRACT_ERRORS[Number(m[1])], raw);
    if (/reputation/i.test(raw))
      return friendlyError(
        "The contract refused this merchant on reputation grounds (flagged, " +
        "or below the vault minimum). The owner can review the score in the console.", raw);
    if (/refund/i.test(raw))
      return friendlyError(
        "The contract refused this refund action — the request may already be " +
        "approved, rejected, cancelled, or not yours to act on.", raw);
    if (/topup|top_up|top-up/i.test(raw))
      return friendlyError(
        "Auto top-up is not due yet, is disabled, or the vault balance is still " +
        "above the threshold.", raw);
    if (/insufficient|balance.*(low|not enough)|#10\b|trustline/i.test(raw))
      return friendlyError(
        "Not enough testnet USDC (or no USDC trustline) in the connected wallet for this " +
        action.replace(/_/g, " ") + ". Fund the wallet on testnet and try again.", raw);
    if (/auth|unauthorized|require_auth/i.test(raw))
      return friendlyError(
        "The contract rejected this: the connected wallet is not authorized for " +
        action.replace(/_/g, " ") + " on this vault.", raw);
    return friendlyError(
      "The network rejected this " + action.replace(/_/g, " ") +
      " during simulation, so nothing was signed or sent. Detail: " + raw.slice(0, 300), raw);
  }

  // Full flow: validate -> build -> simulate/prepare -> sign (callback)
  // -> submit -> poll until SUCCESS/FAILED. sign(xdr) must return the
  // signed XDR string (browser: Varial; proof script: a testnet key).
  // opts.context {isDemoVault} enables the demo-deposit guard.
  // Returns {hash, validated, contractId? (create_vault), pending?}.
  async function executeOwnerAction(opts) {
    var S = assertSdk(opts.sdk);
    var v = validateAction(opts.action, opts.inputs || {}, opts.walletAddress,
      opts.ownerAddress, opts.context);
    var rpc = opts.rpc || new S.rpc.Server(opts.rpcUrl || RPC_URL);
    var onStatus = opts.onStatus || function () {};
    onStatus("Preparing " + (ACTION_LABELS[v.action] || v.action).toLowerCase() + "…");
    var account;
    try {
      account = await rpc.getAccount(opts.walletAddress);
    } catch (e) {
      throw friendlyError(
        "Could not load your account from Stellar testnet. Is the wallet funded on Testnet?", e && e.message);
    }
    var tx = new S.TransactionBuilder(account, {
      fee: "1000000", networkPassphrase: S.Networks.TESTNET,
    }).addOperation(buildOperation(S, v, opts.walletAddress, opts.vault))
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
      if (got && got.status === "SUCCESS") {
        var out = { hash: hash, validated: v };
        if (v.action === "create_vault" && got.returnValue) {
          try { out.contractId = S.Address.fromScVal(got.returnValue).toString(); }
          catch (e) { /* contract id also derivable from explorer */ }
        }
        return out;
      }
      if (got && got.status === "FAILED")
        throw friendlyError("Transaction failed on-chain (" + hash.slice(0, 8) +
          "…). No funds moved.", got.resultXdr || "");
      await new Promise(function (r) { setTimeout(r, 2000); });
    }
    return { hash: hash, validated: v, pending: true };
  }

  var api = {
    DECIMALS: DECIMALS, RPC_URL: RPC_URL, ACTIONS: ACTIONS,
    V5_ACTIONS: V5_ACTIONS, ROLES: ROLES,
    ACTION_LABELS: ACTION_LABELS, DEMO_VAULT: DEMO_VAULT,
    VAULT_WASM_HASH: VAULT_WASM_HASH, USDC_CONTRACT: USDC_CONTRACT,
    parseAmountToStroops: parseAmountToStroops, fmtStroops: fmtStroops,
    assertAddress: assertAddress, assertContractId: assertContractId,
    assertCategory: assertCategory, parseCategoryCaps: parseCategoryCaps,
    assertSdk: assertSdk, validateAction: validateAction,
    buildArgs: buildArgs, buildOperation: buildOperation,
    executeOwnerAction: executeOwnerAction, friendlyError: friendlyError,
    mapChainError: mapChainError,
  };
  global.LeashOwnerCore = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
