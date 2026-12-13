// Leash phase 9 pure logic: policy simulation/what-if, monthly
// bookkeeping report, merchant-reputation classification, and voice
// alert event detection. Shared by the browser dashboard and the Node
// tests (scripts/test-phase9.mjs) so the exact code the page runs is
// what gets tested. No network, no secrets, no DOM in here.
//
// Honest scope: everything operates on the payment events the caller
// passes in — in the dashboard that is the recent window returned by
// /api/state (about 9,000 ledgers / ~12h of pay events, max 50 rows).
// Simulation and reports therefore describe that window only, never
// full chain history. The UI labels this wherever results are shown.
(function (global) {
  "use strict";

  var DECIMALS = 7;
  var DISCLAIMER =
    "Bookkeeping aid only — not tax, accounting, or legal advice. " +
    "Amounts are Stellar testnet USDC with no real value. Verify " +
    "against the explorer before relying on this report.";
  var WINDOW_NOTE =
    "Built from the recent payment window returned by /api/state " +
    "(~9,000 ledgers, max 50 payments). Older payments in the same " +
    "month are not included, so totals can understate the full month.";

  function toStroops(v) {
    // Accept stroops string/BigInt, or fall back to amountUsdc decimal.
    if (v == null) return 0n;
    if (typeof v === "bigint") return v;
    var s = String(v).trim();
    if (/^-?\d+$/.test(s)) return BigInt(s);
    var n = Number(s);
    return Number.isFinite(n) ? BigInt(Math.round(n * 10 ** DECIMALS)) : 0n;
  }
  function fmtStroops(stroops) {
    var neg = BigInt(stroops) < 0n;
    var s = (neg ? -BigInt(stroops) : BigInt(stroops)).toString().padStart(DECIMALS + 1, "0");
    var whole = s.slice(0, -DECIMALS);
    var frac = s.slice(-DECIMALS).replace(/0+$/, "");
    return (neg ? "-" : "") + (frac ? whole + "." + frac : whole);
  }
  function paymentStroops(p) {
    if (p.amountStroops != null) return toStroops(p.amountStroops);
    if (p.amount != null) return toStroops(p.amount);
    if (p.amountUsdc != null)
      return BigInt(Math.round(Number(p.amountUsdc) * 10 ** DECIMALS));
    return 0n;
  }
  function paymentTimeMs(p) {
    if (p.closedAt) { var t = Date.parse(p.closedAt); if (Number.isFinite(t)) return t; }
    if (p.createdAt) return Number(p.createdAt) * 1000;
    if (p.created_at) return Number(p.created_at) * 1000;
    return null;
  }

  // ---- 4. Policy simulation / what-if --------------------------------
  // Replay real recent payments (chronological) against candidate caps.
  // opts: {perTxStroops, dailyStroops, hoursEnabled, startHour, endHour,
  //        agent} — agent null/"all" replays every agent under the same
  // candidate caps, with a separate daily counter per agent (matching
  // the contract). A rejected payment does not consume daily budget,
  // exactly like an on-chain revert. Office hours are UTC, end
  // exclusive, start > end wraps past midnight (contract semantics).
  function inHours(hourUtc, startHour, endHour) {
    if (startHour === endHour) return true; // caller validates; treat as open
    if (startHour < endHour) return hourUtc >= startHour && hourUtc < endHour;
    return hourUtc >= startHour || hourUtc < endHour;
  }
  function simulatePolicy(payments, opts) {
    opts = opts || {};
    var perTx = toStroops(opts.perTxStroops);
    var daily = toStroops(opts.dailyStroops);
    var hoursEnabled = Boolean(opts.hoursEnabled);
    var startHour = Number(opts.startHour ?? 0);
    var endHour = Number(opts.endHour ?? 0);
    var agentFilter = opts.agent && opts.agent !== "all" ? String(opts.agent) : null;
    var rows = (payments ?? [])
      .filter(function (p) { return !agentFilter || p.agent === agentFilter; })
      .map(function (p) { return { p: p, t: paymentTimeMs(p), amt: paymentStroops(p) }; })
      .sort(function (a, b) { return (a.t ?? 0) - (b.t ?? 0) || (a.p.ledger ?? 0) - (b.p.ledger ?? 0); });
    var spentByAgentDay = {}; // "agent|YYYY-MM-DD" -> stroops that would have passed
    var pass = 0, reject = 0, passStroops = 0n, rejectStroops = 0n;
    var results = rows.map(function (r) {
      var day = r.t != null ? new Date(r.t).toISOString().slice(0, 10) : "unknown-day";
      var key = (r.p.agent ?? "?") + "|" + day;
      var spent = spentByAgentDay[key] ?? 0n;
      var verdict = "pass", reason = "within candidate caps";
      if (perTx > 0n && r.amt > perTx) {
        verdict = "reject"; reason = "over per-tx cap ($" + fmtStroops(perTx) + ")";
      } else if (hoursEnabled && r.t != null &&
                 !inHours(new Date(r.t).getUTCHours(), startHour, endHour)) {
        verdict = "reject";
        reason = "outside office hours " + startHour + ":00–" + endHour + ":00 UTC";
      } else if (daily > 0n && spent + r.amt > daily) {
        verdict = "reject";
        reason = "would exceed daily cap ($" + fmtStroops(spent) + " already passed that day, cap $" +
          fmtStroops(daily) + ")";
      }
      if (verdict === "pass") {
        spentByAgentDay[key] = spent + r.amt;
        pass++; passStroops += r.amt;
      } else { reject++; rejectStroops += r.amt; }
      return {
        txHash: r.p.txHash ?? null, ledger: r.p.ledger ?? null,
        closedAt: r.p.closedAt ?? null, agent: r.p.agent ?? null,
        merchant: r.p.merchant ?? null,
        amountStroops: r.amt.toString(), amountUsdc: fmtStroops(r.amt),
        verdict: verdict, reason: reason,
        explorer: r.p.explorer ?? (r.p.txHash
          ? "https://stellar.expert/explorer/testnet/tx/" + r.p.txHash : null),
      };
    });
    return {
      total: results.length, pass: pass, reject: reject,
      passStroops: passStroops.toString(), passUsdc: fmtStroops(passStroops),
      rejectStroops: rejectStroops.toString(), rejectUsdc: fmtStroops(rejectStroops),
      candidate: {
        perTxUsdc: fmtStroops(perTx), dailyUsdc: fmtStroops(daily),
        hoursEnabled: hoursEnabled,
        startHour: hoursEnabled ? startHour : null,
        endHour: hoursEnabled ? endHour : null,
        agent: agentFilter ?? "all",
      },
      windowNote: "Simulation on the recent payment window only (" + results.length +
        " real payments replayed). It does not predict future payments and " +
        "does not check allowlist, expiry, category, USD, freeze, or reputation rules.",
      results: results,
    };
  }

  // ---- 7. Tax / bookkeeping monthly report ---------------------------
  function monthKeyOf(p) {
    var t = paymentTimeMs(p);
    return t != null ? new Date(t).toISOString().slice(0, 7) : null;
  }
  function totalsBy(rows, keyFn) {
    var map = {};
    for (var i = 0; i < rows.length; i++) {
      var k = keyFn(rows[i]) ?? "unknown";
      if (!map[k]) map[k] = { key: k, count: 0, stroops: 0n };
      map[k].count++;
      map[k].stroops += paymentStroops(rows[i]);
    }
    return Object.values(map)
      .sort(function (a, b) { return a.stroops > b.stroops ? -1 : a.stroops < b.stroops ? 1 : 0; })
      .map(function (r) {
        return { key: r.key, count: r.count,
          totalStroops: r.stroops.toString(), totalUsdc: fmtStroops(r.stroops) };
      });
  }
  // opts: {month "YYYY-MM", merchantCategories {merchant: category|null},
  //        vault, network, generatedAt}
  function buildMonthlyReport(payments, opts) {
    opts = opts || {};
    var month = String(opts.month ?? "");
    if (!/^\d{4}-\d{2}$/.test(month))
      throw new Error("Report month must look like YYYY-MM (got \"" + month + "\").");
    var cats = opts.merchantCategories ?? {};
    var rows = (payments ?? []).filter(function (p) { return monthKeyOf(p) === month; })
      .slice()
      .sort(function (a, b) { return (paymentTimeMs(a) ?? 0) - (paymentTimeMs(b) ?? 0); });
    var total = rows.reduce(function (s, p) { return s + paymentStroops(p); }, 0n);
    var hasCategories = rows.some(function (p) { return cats[p.merchant]; });
    return {
      kind: "leash-monthly-bookkeeping-report",
      period: month,
      network: opts.network ?? "stellar:testnet",
      vault: opts.vault ?? null,
      asset: "testnet USDC (7 decimals)",
      generatedAt: opts.generatedAt ?? new Date().toISOString(),
      paymentCount: rows.length,
      totalStroops: total.toString(),
      totalUsdc: fmtStroops(total),
      byAgent: totalsBy(rows, function (p) { return p.agent; }),
      byMerchant: totalsBy(rows, function (p) { return p.merchant; }),
      byCategory: hasCategories
        ? totalsBy(rows, function (p) { return cats[p.merchant] ?? "uncategorized"; })
        : [],
      categoryNote: hasCategories
        ? "Category is the merchant's current on-chain category label; it may differ from the label at payment time."
        : "No merchant categories are set for these payments, so no category totals are shown.",
      windowNote: WINDOW_NOTE,
      disclaimer: DISCLAIMER,
      payments: rows.map(function (p) {
        return {
          closedAt: p.closedAt ?? null, ledger: p.ledger ?? null,
          txHash: p.txHash ?? null, agent: p.agent ?? null,
          merchant: p.merchant ?? null,
          category: cats[p.merchant] ?? null,
          amountStroops: paymentStroops(p).toString(),
          amountUsdc: fmtStroops(paymentStroops(p)),
          explorer: p.explorer ?? (p.txHash
            ? "https://stellar.expert/explorer/testnet/tx/" + p.txHash : null),
        };
      }),
    };
  }
  function csvCell(v) { return '"' + String(v ?? "").replace(/"/g, '""') + '"'; }
  function reportToCsv(report) {
    var lines = [[
      "closed_at_utc", "ledger", "tx_hash", "agent", "merchant",
      "category", "amount_usdc", "amount_stroops", "explorer",
    ].join(",")];
    for (var i = 0; i < report.payments.length; i++) {
      var p = report.payments[i];
      lines.push([p.closedAt, p.ledger, p.txHash, p.agent, p.merchant,
        p.category ?? "", p.amountUsdc, p.amountStroops, p.explorer]
        .map(csvCell).join(","));
    }
    // Summary trailer, #-prefixed so data rows stay machine-readable.
    lines.push("");
    lines.push("# Leash monthly bookkeeping report — period " + report.period +
      " · network " + report.network + " · vault " + (report.vault ?? "unknown"));
    lines.push("# payments " + report.paymentCount + " · total " + report.totalUsdc + " testnet USDC");
    lines.push("# " + report.windowNote);
    lines.push("# " + report.disclaimer);
    return lines.join("\n") + "\n";
  }

  // ---- 8. Merchant reputation classification -------------------------
  // Normalize whatever shape the v5 getter returns into
  // {merchant, score|null, flagged, note, warning, level}.
  // level: "unknown" (no record), "ok", "low" (below min), "flagged".
  function normalizeReputation(merchant, raw, minScore) {
    var min = minScore == null ? null : Number(minScore);
    if (raw == null)
      return { merchant: merchant, score: null, flagged: false, note: null,
        level: "unknown", warning: null, minScore: min };
    var r = Array.isArray(raw) ? { score: raw[0], flagged: raw[1], note: raw[2] } : raw;
    var scoreRaw = r.score ?? r.reputation ?? r.value ?? null;
    var score = scoreRaw == null ? null : Number(scoreRaw);
    if (score != null && !Number.isFinite(score)) score = null;
    var flagged = Boolean(r.flagged ?? r.is_flagged ?? r.blocked ?? false);
    var note = r.note ?? r.reason ?? null;
    var level = flagged ? "flagged"
      : score == null ? "unknown"
      : min != null && score < min ? "low" : "ok";
    var warning = level === "flagged"
      ? "Flagged merchant — the owner marked this merchant as risky."
      : level === "low"
        ? "Reputation " + score + " is below the vault minimum of " + min + "."
        : null;
    return { merchant: merchant, score: score, flagged: flagged,
      note: note ? String(note) : null, level: level, warning: warning, minScore: min };
  }

  // ---- 12. Voice alert event detection -------------------------------
  // Diff two /api/state snapshots. First snapshot (prev null) announces
  // nothing — alerts fire on changes only, never on page load.
  // Events: approval-needed (new pending id), agent-frozen (newly
  // frozen), low-budget (agent spent >=80% of daily cap, or vault
  // balance below the combined daily caps). Each event has a stable
  // key so the caller can speak each once.
  function detectVoiceEvents(prev, next, nowMs) {
    if (!prev || !next) return [];
    var now = nowMs ?? Date.now();
    var events = [];
    var prevPending = new Set((prev.pendingApprovals ?? []).map(function (p) { return String(p.id); }));
    for (var i = 0; i < (next.pendingApprovals ?? []).length; i++) {
      var p = next.pendingApprovals[i];
      if (!prevPending.has(String(p.id)))
        events.push({ key: "approval:" + p.id, type: "approval-needed",
          text: "Leash: approval needed. A payment of " +
            fmtStroops(paymentStroops(p)) + " dollars is waiting in your approval inbox." });
    }
    var label = function (s, addr) {
      var idx = (s.agents ?? []).findIndex(function (a) { return a.address === addr; });
      return idx >= 0 && idx < 26 ? "Agent " + String.fromCharCode(65 + idx)
        : "An agent";
    };
    for (var j = 0; j < (next.agents ?? []).length; j++) {
      var a = next.agents[j];
      var frozenUntil = Number(next.freeze?.[a.address]?.state?.frozen_until ?? 0) * 1000;
      var prevFrozenUntil = Number(prev.freeze?.[a.address]?.state?.frozen_until ?? 0) * 1000;
      if (frozenUntil > now && prevFrozenUntil <= now)
        events.push({ key: "frozen:" + a.address + ":" + frozenUntil, type: "agent-frozen",
          text: "Leash: " + label(next, a.address) +
            " was auto-frozen by its velocity rule. It cannot pay until the freeze ends or you unfreeze it." });
      var dailyCap = toStroops(a.policy?.daily_cap ?? 0);
      var spent = toStroops(a.policy?.spentTodayStroops ?? 0);
      var prevAgent = (prev.agents ?? []).find(function (x) { return x.address === a.address; });
      var prevSpent = toStroops(prevAgent?.policy?.spentTodayStroops ?? 0);
      var day = new Date(now).toISOString().slice(0, 10);
      if (dailyCap > 0n && spent * 100n >= dailyCap * 80n &&
          prevSpent * 100n < dailyCap * 80n)
        events.push({ key: "lowbudget:" + a.address + ":" + day, type: "low-budget",
          text: "Leash: " + label(next, a.address) + " has spent " +
            fmtStroops(spent) + " of its " + fmtStroops(dailyCap) +
            " dollar daily cap." });
    }
    var balance = toStroops(next.balanceStroops ?? 0);
    var prevBalance = toStroops(prev.balanceStroops ?? 0);
    var combinedDaily = (next.agents ?? []).reduce(function (s, a) {
      return s + toStroops(a.policy?.daily_cap ?? 0);
    }, 0n);
    if (combinedDaily > 0n && balance < combinedDaily && prevBalance >= combinedDaily)
      events.push({ key: "vaultlow:" + new Date(now).toISOString().slice(0, 10),
        type: "low-budget",
        text: "Leash: vault balance is " + fmtStroops(balance) +
          " dollars, below the combined daily caps of " + fmtStroops(combinedDaily) +
          " dollars. Consider a top-up." });
    return events;
  }

  var api = {
    DISCLAIMER: DISCLAIMER, WINDOW_NOTE: WINDOW_NOTE,
    toStroops: toStroops, fmtStroops: fmtStroops,
    simulatePolicy: simulatePolicy, inHours: inHours,
    buildMonthlyReport: buildMonthlyReport, reportToCsv: reportToCsv,
    normalizeReputation: normalizeReputation,
    detectVoiceEvents: detectVoiceEvents,
  };
  global.LeashPhase9 = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
