// GET /api/policy[?agent=G...] — public read-only agent policies.
// No agent param: every agent on the demo vault. With agent: just
// that agent (404 when it has no policy). See docs/API.md.
import { getState, guardReadOnly, sendJson, sendChainError, queryParam, ADDRESS_RE } from "./_leash.js";

export default async function handler(req, res) {
  if (guardReadOnly(req, res)) return;
  const agent = queryParam(req, "agent");
  if (agent != null && !ADDRESS_RE.test(String(agent))) {
    return sendJson(res, { error: "invalid agent address",
      detail: "agent must be a Stellar address (G…, 56 characters)." }, { status: 400, maxAge: 0 });
  }
  try {
    const s = await getState();
    const base = { network: s.network, vault: s.vault, vaultVersion: s.vaultVersion,
      owner: s.owner, balanceUsdc: s.balanceUsdc, readAt: s.readAt };
    if (agent) {
      const found = (s.agents ?? []).find((a) => a.address === agent);
      if (!found)
        return sendJson(res, { ...base, error: "no policy for agent",
          detail: "This address has no policy on the demo vault." }, { status: 404 });
      return sendJson(res, { ...base, agent: found.address, policy: found.policy,
        freeze: s.freeze?.[found.address] ?? null,
        policyVersions: s.policyVersions?.[found.address] ?? null });
    }
    return sendJson(res, { ...base, agentCount: s.agentCount,
      agents: (s.agents ?? []).map((a) => ({ address: a.address, policy: a.policy })) });
  } catch (err) {
    sendChainError(res, err);
  }
}
