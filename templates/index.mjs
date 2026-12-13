// Leash policy templates: validated presets an owner can apply to an
// agent instead of inventing caps from scratch. A template is only a
// starting point — the on-chain policy is what enforces anything, and
// the owner still chooses the agent and the merchant allowlist.
//
// Templates live as JSON next to this file (research/trading/content
// for agents; kids-weekly/employee-expenses for human allowance mode)
// so they are easy to review and diff.
import { readFileSync, readdirSync } from "node:fs";
import { parseAmountToStroops, formatStroops, assertAddress } from "../sdk/src/index.js";

const DIR = new URL("./", import.meta.url);
const RISKS = ["low", "medium", "high"];

/** Validate one template object. Returns it unchanged or throws clearly. */
export function validateTemplate(raw, source = "template") {
  const fail = (msg) => { throw new Error(`${source}: ${msg}`); };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("expected a JSON object.");
  for (const field of ["id", "name", "description", "useCase", "perTxCapUsdc", "dailyCapUsdc"]) {
    if (typeof raw[field] !== "string" || !raw[field].trim())
      fail(`"${field}" must be a non-empty string.`);
  }
  if (!/^[a-z][a-z0-9-]*$/.test(raw.id)) fail(`"id" must be lowercase kebab-case, got "${raw.id}".`);
  let perTx, daily;
  try {
    perTx = parseAmountToStroops(raw.perTxCapUsdc, "perTxCapUsdc");
    daily = parseAmountToStroops(raw.dailyCapUsdc, "dailyCapUsdc");
  } catch (err) { fail(err.message); }
  if (perTx > daily)
    fail(`perTxCapUsdc (${raw.perTxCapUsdc}) cannot exceed dailyCapUsdc (${raw.dailyCapUsdc}).`);
  if (!Number.isInteger(raw.expiryDays) || raw.expiryDays < 1 || raw.expiryDays > 365)
    fail('"expiryDays" must be an integer between 1 and 365.');
  if (raw.allowlistMode !== "required")
    fail('"allowlistMode" must be "required" — Leash policies always name their merchants.');
  if (!Number.isFinite(raw.nearCapThresholdPct) ||
      raw.nearCapThresholdPct < 1 || raw.nearCapThresholdPct > 100)
    fail('"nearCapThresholdPct" must be between 1 and 100.');
  if (!RISKS.includes(raw.risk)) fail(`"risk" must be one of: ${RISKS.join(", ")}.`);
  if (raw.audience != null && !["agent", "human"].includes(raw.audience))
    fail('"audience" must be "agent" or "human" when present.');
  if (!Array.isArray(raw.notes) || !raw.notes.length ||
      raw.notes.some((n) => typeof n !== "string" || !n.trim()))
    fail('"notes" must be a non-empty array of strings.');
  return raw;
}

/** All bundled templates, validated, sorted by id. */
export function listTemplates() {
  return readdirSync(DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => validateTemplate(
      JSON.parse(readFileSync(new URL(f, DIR), "utf8")), `templates/${f}`));
}

/** One template by id ("research" | "trading" | "content" | …). */
export function loadTemplate(id) {
  const found = listTemplates().find((t) => t.id === id);
  if (!found)
    throw new Error(`Unknown template "${id}". Available: ${listTemplates().map((t) => t.id).join(", ")}.`);
  return found;
}

/**
 * Turn a template into concrete set-policy parameters for one agent.
 * The allowlist is always owner-supplied (a template never names
 * merchants). Returns human amounts for the SDK's buildSetPolicyTx
 * plus stroops/expiry for display and notification thresholds.
 */
export function templateToPolicyParams(template, { agent, allowlist, nowMs = Date.now() } = {}) {
  const t = validateTemplate(template, `template "${template?.id ?? "?"}"`);
  assertAddress(agent, "Agent address");
  const list = (Array.isArray(allowlist) ? allowlist : String(allowlist ?? "").split(","))
    .map((x) => String(x).trim()).filter(Boolean);
  if (!list.length)
    throw new Error("Merchant allowlist is empty. A template never names merchants — supply at least one merchant address.");
  list.forEach((a, i) => assertAddress(a, `Allowlist address ${i + 1}`));
  const perTxCapStroops = parseAmountToStroops(t.perTxCapUsdc, "Per-tx cap");
  const dailyCapStroops = parseAmountToStroops(t.dailyCapUsdc, "Daily cap");
  return {
    templateId: t.id,
    agent,
    perTxCap: formatStroops(perTxCapStroops),
    dailyCap: formatStroops(dailyCapStroops),
    perTxCapStroops: perTxCapStroops.toString(),
    dailyCapStroops: dailyCapStroops.toString(),
    expiryDays: t.expiryDays,
    expirySecs: Math.floor(nowMs / 1000) + t.expiryDays * 86_400,
    allowlist: list,
    nearCapThresholdPct: t.nearCapThresholdPct,
  };
}
