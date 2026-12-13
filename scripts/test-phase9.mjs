// Phase 9 tests: simulation/what-if, monthly report, reputation
// classification, voice-event detection, v5 owner-core validation +
// argument building (exact contract signatures), and public API
// guards (405 / 400 / docs) without network.
//   node scripts/test-phase9.mjs
import { createRequire } from "node:module";
import * as StellarSdk from "@stellar/stellar-sdk";

createRequire(import.meta.url)("../dashboard/phase9-core.js");
createRequire(import.meta.url)("../dashboard/owner-core.js");
const P9 = globalThis.LeashPhase9;
const core = globalThis.LeashOwnerCore;
let failures = 0;
const check = (name, cond, extra = "") => {
  if (!cond) failures++;
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${extra ? " — " + extra : ""}`);
};
const OWNER = "GDOEW2OAKV7O5ROZJ3AOCA3W7XJJ3FKBI2BXI57L2UCLHJEKHDAKNEKV";
const AGENT = "GDG74QDZXYPBAT67YBKK7VDHYGTEZBSIWDWKWZKTLFT4OZ6G76YBTU2M";
const AGENT_B = "GCLTJ6C67SGSCJGQZRTYL2MJG4Z7ZDG3JJZCA734QJVQAXPUWXTATG3L";
const MERCHANT = "GC5V3LZ2OM4SMLSOPTAQZEOELLB5R4KGR5PUEZ5UUHG43J6XGCE7TYWD";
const pay = (agent, usdc, closedAt, merchant = MERCHANT) => ({
  agent, merchant, closedAt, ledger: 1,
  amountStroops: String(Math.round(usdc * 1e7)), amountUsdc: String(usdc),
  txHash: "a".repeat(64),
});

// ---- simulation ----
const payments = [
  pay(AGENT, 0.05, "2026-12-13T10:00:00Z"),
  pay(AGENT, 0.50, "2026-12-13T11:00:00Z"), // over per-tx 0.10
  pay(AGENT, 0.08, "2026-12-13T12:00:00Z"),
  pay(AGENT, 0.08, "2026-12-13T13:00:00Z"), // daily: .05+.08+.08=.21 > .20 reject
  pay(AGENT_B, 0.08, "2026-12-13T13:30:00Z"), // other agent, own counter
  pay(AGENT, 0.05, "2026-12-14T03:00:00Z"), // outside 9-17, new day
];
let sim = P9.simulatePolicy(payments, {
  perTxStroops: 1000000n, dailyStroops: 2000000n });
check("sim pass/reject counts", sim.pass === 4 && sim.reject === 2,
  `pass=${sim.pass} reject=${sim.reject}`);
check("sim rejected does not consume daily budget",
  sim.results[3].verdict === "reject" && /daily cap/.test(sim.results[3].reason));
check("sim per-agent daily counters", sim.results[4].verdict === "pass");
check("sim totals", sim.passUsdc === "0.26" && sim.rejectUsdc === "0.58",
  `${sim.passUsdc}/${sim.rejectUsdc}`);
sim = P9.simulatePolicy(payments, {
  perTxStroops: 10000000n, dailyStroops: 100000000n,
  hoursEnabled: true, startHour: 9, endHour: 17 });
check("sim office hours rejects 03:00 UTC",
  sim.results.at(-1).verdict === "reject" && /office hours/.test(sim.results.at(-1).reason));
check("sim wrap hours", P9.inHours(23, 22, 6) && P9.inHours(3, 22, 6) && !P9.inHours(12, 22, 6));
sim = P9.simulatePolicy(payments, {
  perTxStroops: 1000000n, dailyStroops: 2000000n, agent: AGENT_B });
check("sim agent filter", sim.total === 1 && sim.pass === 1);
check("sim honest window note", /recent payment window only/.test(sim.windowNote));

// ---- monthly report ----
const report = P9.buildMonthlyReport([
  pay(AGENT, 0.05, "2026-12-01T10:00:00Z"),
  pay(AGENT_B, 0.10, "2026-12-02T10:00:00Z"),
  pay(AGENT, 1.00, "2026-11-30T10:00:00Z"), // other month, excluded
], { month: "2026-12", merchantCategories: { [MERCHANT]: "api" },
     vault: "CDEMO", network: "stellar:testnet", generatedAt: "2026-12-13T00:00:00Z" });
check("report month filter + total",
  report.paymentCount === 2 && report.totalUsdc === "0.15");
check("report by agent", report.byAgent.length === 2 &&
  report.byAgent[0].key === AGENT_B && report.byAgent[0].totalUsdc === "0.1");
check("report by category", report.byCategory[0]?.key === "api" &&
  report.byCategory[0]?.totalUsdc === "0.15");
check("report disclaimer + window note",
  /not tax/.test(report.disclaimer) && /recent payment window/.test(report.windowNote));
const csv = P9.reportToCsv(report);
check("report csv rows + trailer",
  csv.startsWith("closed_at_utc,ledger,tx_hash") &&
  csv.includes("# Leash monthly bookkeeping report") &&
  csv.split("\n").filter(l => l.startsWith('"2026-12')).length === 2);
const noCat = P9.buildMonthlyReport([pay(AGENT, 0.05, "2026-12-01T10:00:00Z")],
  { month: "2026-12", merchantCategories: {} });
check("report no categories labeled", noCat.byCategory.length === 0 &&
  /No merchant categories/.test(noCat.categoryNote));
let threw = false;
try { P9.buildMonthlyReport([], { month: "Dec" }); } catch { threw = true; }
check("report bad month throws", threw);

// ---- reputation ----
check("rep unknown", P9.normalizeReputation(MERCHANT, null, 50).level === "unknown");
check("rep ok", P9.normalizeReputation(MERCHANT, { score: 80, flagged: false }, 50).level === "ok");
const low = P9.normalizeReputation(MERCHANT, { score: 30, flagged: false }, 50);
check("rep low + warning", low.level === "low" && /below the vault minimum/.test(low.warning));
const flagged = P9.normalizeReputation(MERCHANT, { score: 90, flagged: true }, 50);
check("rep flagged wins over score", flagged.level === "flagged" && /Flagged/.test(flagged.warning));
check("rep no minimum", P9.normalizeReputation(MERCHANT, { score: 10, flagged: false }, null).level === "ok");

// ---- voice events ----
const base = {
  pendingApprovals: [], balanceStroops: "500000000",
  agents: [{ address: AGENT, policy: { daily_cap: "50000000", spentTodayStroops: "0" } }],
  freeze: { [AGENT]: { state: { frozen_until: 0 } } },
};
check("voice first snapshot silent", P9.detectVoiceEvents(null, base).length === 0);
check("voice no change silent", P9.detectVoiceEvents(base, structuredClone(base)).length === 0);
const now = Date.parse("2026-12-13T12:00:00Z");
const changed = structuredClone(base);
changed.pendingApprovals = [{ id: "7", amountStroops: "5000000" }];
changed.freeze[AGENT].state.frozen_until = Math.floor(now / 1000) + 600;
changed.agents[0].policy.spentTodayStroops = "45000000"; // 90% of cap
const events = P9.detectVoiceEvents(base, changed, now);
check("voice approval+freeze+low-budget",
  events.map(e => e.type).sort().join(",") === "agent-frozen,approval-needed,low-budget",
  events.map(e => e.type).join(","));
check("voice stable keys", events.every(e => e.key && e.text.startsWith("Leash:")));

// ---- v5 owner-core validation (exact signatures) ----
const v = (action, inputs, wallet = OWNER, owner = OWNER, ctx) =>
  core.validateAction(action, inputs, wallet, owner, ctx);
check("pay_agent ok for sending agent",
  v("pay_agent", { agent: AGENT, toAgent: AGENT_B, amount: "0,10" }, AGENT).amountStroops === 1000000n);
let msg = "";
try { v("pay_agent", { agent: AGENT, toAgent: AGENT_B, amount: "0,10" }, OWNER); }
catch (e) { msg = e.message; }
check("pay_agent owner cannot sign for agent", /sending robot itself/.test(msg));
msg = "";
try { v("pay_agent", { agent: AGENT, toAgent: AGENT, amount: "1" }, AGENT); }
catch (e) { msg = e.message; }
check("pay_agent self blocked", /same address/.test(msg));
const topup = v("set_topup", { amount: "5", intervalSecs: "86400", maxTotal: "50" });
check("set_topup ok + first_due now", topup.maxTotalStroops === 500000000n && topup.firstDue > 0);
check("set_topup max_total 0 = unlimited",
  v("set_topup", { amount: "5", intervalSecs: "60", maxTotal: "0" }).maxTotalStroops === 0n);
msg = "";
try { v("set_topup", { amount: "5", intervalSecs: "30", maxTotal: "50" }); }
catch (e) { msg = e.message; }
check("set_topup interval <60 blocked", /at least 60/.test(msg));
check("cancel_topup owner ok", v("cancel_topup", {}).action === "cancel_topup");
msg = "";
try { v("cancel_topup", {}, AGENT); } catch (e) { msg = e.message; }
check("cancel_topup non-owner blocked", /owner-only/.test(msg));
check("rollback owner ok",
  v("rollback_policy", { agent: AGENT, version: "2" }).version === 2n);
check("rollback admin ok",
  v("rollback_policy", { agent: AGENT, version: "2" }, AGENT, OWNER, { callerRole: "Admin" }).version === 2n);
msg = "";
try { v("rollback_policy", { agent: AGENT, version: "2" }, AGENT, OWNER, { callerRole: "Viewer" }); }
catch (e) { msg = e.message; }
check("rollback viewer blocked", /owner or a team Admin/.test(msg));
check("set_role ok", v("set_role", { roleAddress: AGENT, role: "Watcher" }).role === "Watcher");
msg = "";
try { v("set_role", { roleAddress: AGENT, role: "Superuser" }); } catch (e) { msg = e.message; }
check("set_role bad role blocked", /Admin, Watcher, Viewer/.test(msg));
msg = "";
try { v("set_role", { roleAddress: OWNER, role: "Viewer" }); } catch (e) { msg = e.message; }
check("set_role owner demotion blocked", /vault owner/.test(msg));
check("set_merchant_reputation ok",
  v("set_merchant_reputation", { merchant: MERCHANT, score: "80", flagged: true }).score === 80);
msg = "";
try { v("set_merchant_reputation", { merchant: MERCHANT, score: "101" }); } catch (e) { msg = e.message; }
check("reputation score >100 blocked", /0 to 100/.test(msg));
check("set_min_reputation ok", v("set_min_reputation", { score: "50" }).score === 50);
const refund = v("request_refund",
  { agent: AGENT, merchant: MERCHANT, amount: "0,05", refHashHex: "ab".repeat(32) });
check("request_refund ok", refund.refHashHex.length === 64);
msg = "";
try { v("request_refund", { agent: AGENT, merchant: MERCHANT, amount: "1", refHashHex: "xyz" }); }
catch (e) { msg = e.message; }
check("request_refund bad ref blocked", /64 hex/.test(msg));
msg = "";
try {
  v("request_refund", { agent: AGENT, merchant: MERCHANT, amount: "1", refHashHex: "ab".repeat(32) }, AGENT_B);
} catch (e) { msg = e.message; }
check("request_refund stranger blocked", /owner or by the robot/.test(msg));
check("approve_refund merchant path (not owner-only)",
  v("approve_refund", { id: "3" }, MERCHANT).id === 3n);
check("cancel_refund ok", v("cancel_refund", { id: "3" }, AGENT).id === 3n);
check("approve_topup_allowance ok",
  v("approve_topup_allowance", { amount: "50", spender: core.DEMO_VAULT, expirationLedger: 123 })
    .expirationLedger === 123);

// ---- v5 argument building against the real SDK ----
const S = StellarSdk;
const args = (action, inputs, wallet = OWNER) =>
  core.buildArgs(S, v(action, inputs, wallet), wallet);
const native = (scvals) => scvals.map((x) => S.scValToNative(x));
const payAgentArgs = native(args("pay_agent",
  { agent: AGENT, toAgent: AGENT_B, amount: "0,10" }, AGENT));
check("args pay_agent(agent,to_agent,amount)",
  payAgentArgs[0] === AGENT && payAgentArgs[1] === AGENT_B && payAgentArgs[2] === 1000000n);
const topupArgs = native(args("set_topup", { amount: "5", intervalSecs: "86400", maxTotal: "50" }));
check("args set_topup(amount,interval,first_due,max_total)",
  topupArgs.length === 4 && topupArgs[0] === 50000000n && topupArgs[1] === 86400n &&
  topupArgs[3] === 500000000n, JSON.stringify(topupArgs, (_, x) => typeof x === "bigint" ? String(x) : x));
check("args rollback_policy(caller,agent,version)",
  JSON.stringify(native(args("rollback_policy", { agent: AGENT, version: "2" })),
    (_, x) => typeof x === "bigint" ? String(x) : x) ===
  JSON.stringify([OWNER, AGENT, "2"]));
const roleArgs = args("set_role", { roleAddress: AGENT, role: "Admin" });
check("args set_role enum Vec[Symbol]",
  roleArgs[1].type === "scvVec" &&
  S.scValToNative(roleArgs[1])[0] === "Admin");
const refundArgs = args("request_refund",
  { agent: AGENT, merchant: MERCHANT, amount: "0,05", refHashHex: "ab".repeat(32) });
check("args request_refund(caller,agent,merchant,amount,ref_hash)",
  refundArgs.length === 5 && refundArgs[4].type === "scvBytes" &&
  S.scValToNative(refundArgs[4]).length === 32);
check("args cancel_refund(caller,id)",
  native(args("cancel_refund", { id: "3" }, AGENT))[0] === AGENT);
check("args approve_refund(id) only", args("approve_refund", { id: "3" }, MERCHANT).length === 1);
const allowOp = core.buildOperation(S,
  v("approve_topup_allowance", { amount: "50", spender: core.DEMO_VAULT, expirationLedger: 999 }),
  OWNER, core.DEMO_VAULT);
const allowJson = JSON.stringify(allowOp);
check("allowance op targets token approve",
  allowJson.includes(core.USDC_CONTRACT) && allowJson.includes('"function_name":"approve"'));

// ---- public API guards (no network paths) ----
const mockRes = () => {
  const r = { headers: {}, code: 0, body: "",
    setHeader(k, val) { r.headers[k] = val; },
    status(c) { r.code = c; return r; },
    send(b) { r.body = b; }, json(o) { r.body = JSON.stringify(o); } };
  return r;
};
const docs = (await import("../dashboard/api/docs.js")).default;
let res = mockRes();
docs({ method: "GET", query: {} }, res);
check("api docs 200 + CORS + endpoints",
  res.code === 200 && res.headers["access-control-allow-origin"] === "*" &&
  JSON.parse(res.body).endpoints.length === 6);
res = mockRes();
docs({ method: "POST", query: {} }, res);
check("api docs POST 405", res.code === 405);
res = mockRes();
docs({ method: "OPTIONS", query: {} }, res);
check("api docs OPTIONS 204", res.code === 204);
const policy = (await import("../dashboard/api/policy.js")).default;
res = mockRes();
await policy({ method: "GET", query: { agent: "bad" } }, res);
check("api policy bad agent 400", res.code === 400);
const paymentsApi = (await import("../dashboard/api/payments.js")).default;
res = mockRes();
await paymentsApi({ method: "DELETE", query: {} }, res);
check("api payments DELETE 405", res.code === 405);
const reputationApi = (await import("../dashboard/api/reputation.js")).default;
res = mockRes();
await reputationApi({ method: "GET", query: { merchant: "nope" } }, res);
check("api reputation bad merchant 400", res.code === 400);

console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PHASE 9 TESTS PASS");
process.exit(failures ? 1 : 0);
