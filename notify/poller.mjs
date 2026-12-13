// Vault poller: diff successive vault states and emit deduped
// notification events. Works against any state source with the
// /api/state shape ({ vault, agents: [{address, policy}], payments })
// — the dashboard API, or the SDK client (getState + getPayments).
//
// Honest limits:
// - `spend` comes from on-chain pay events (bounded RPC window).
// - `rejected` and `approval-needed` are NOT on-chain facts. They are
//   emitted only when the state source supplies `rejectedPayments` /
//   `pendingApprovals` arrays (e.g. a merchant server feed).
// - The first poll establishes a baseline: existing payments and an
//   already-revoked agent do not fire, unless emitInitial is set.
import { createEvent } from "./events.mjs";
import { policyView } from "../sdk/src/index.js";

export function createPoller({
  fetchState, onEvent, nearCapThresholdPct = 80, emitInitial = false,
} = {}) {
  if (typeof fetchState !== "function")
    throw new Error("Poller: fetchState() is required (returns the /api/state shape).");
  if (typeof onEvent !== "function")
    throw new Error("Poller: onEvent(event) callback is required.");
  if (!(nearCapThresholdPct > 0 && nearCapThresholdPct <= 100))
    throw new Error("Poller: nearCapThresholdPct must be between 1 and 100.");

  const seen = new Set();       // dedupe keys for spend/rejected/approval
  let prevAgents = null;        // Map address -> {revoked, dailyUsedPct, dayBucket}
  let baselined = false;

  async function pollOnce() {
    const state = await fetchState();
    const vault = state.vault ?? state.vaultId ?? null;
    const emitted = [];
    const emit = async (event) => { emitted.push(event); await onEvent(event); };
    const first = !baselined;

    // spend: new payments, deduped by tx hash + agent + merchant.
    for (const p of state.payments ?? []) {
      const key = `spend:${p.txHash}:${p.agent}:${p.merchant}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (first && !emitInitial) continue;
      await emit(createEvent("spend", {
        id: key, vault, agent: p.agent, merchant: p.merchant,
        amountUsdc: p.amountUsdc, amountStroops: p.amountStroops,
        txHash: p.txHash, occurredAt: p.closedAt ?? undefined,
      }));
    }

    // rejected / approval-needed: only if the source supplies them.
    for (const r of state.rejectedPayments ?? []) {
      const key = `rejected:${r.id ?? `${r.txHash ?? ""}:${r.agent}:${r.reason ?? ""}`}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (first && !emitInitial) continue;
      await emit(createEvent("rejected", {
        id: key, vault, agent: r.agent, merchant: r.merchant,
        amountUsdc: r.amountUsdc, reason: r.reason ?? null, txHash: r.txHash ?? null,
      }));
    }
    for (const a of state.pendingApprovals ?? []) {
      const key = `approval:${a.id ?? `${a.agent}:${a.detail ?? ""}`}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (first && !emitInitial) continue;
      await emit(createEvent("approval-needed", {
        id: key, vault, agent: a.agent ?? null,
        amountUsdc: a.amountUsdc ?? null, detail: a.detail ?? null,
      }));
    }

    // revoked transitions + near-cap crossings, per agent.
    const nextAgents = new Map();
    for (const { address, policy } of state.agents ?? []) {
      const view = policyView(policy);
      if (!view) continue;
      const prev = prevAgents?.get(address);
      nextAgents.set(address, {
        revoked: view.status === "revoked",
        dailyUsedPct: view.dailyUsedPct,
        dayBucket: Number(view.day_bucket),
      });
      if (first && !emitInitial) continue;
      if (view.status === "revoked" && !prev?.revoked) {
        await emit(createEvent("revoked", { vault, agent: address }));
      }
      const crossed = view.dailyUsedPct >= nearCapThresholdPct &&
        (!prev || prev.dailyUsedPct < nearCapThresholdPct ||
          prev.dayBucket !== Number(view.day_bucket));
      if (crossed && view.status === "active") {
        await emit(createEvent("near-cap", {
          vault, agent: address,
          detail: `${view.spentTodayUsdc} of ${view.dailyCapUsdc} USDC used today (${view.dailyUsedPct}%)`,
          data: { spentTodayUsdc: view.spentTodayUsdc, dailyCapUsdc: view.dailyCapUsdc,
            dailyUsedPct: view.dailyUsedPct, thresholdPct: nearCapThresholdPct },
        }));
      }
    }
    prevAgents = nextAgents;
    baselined = true;
    return emitted;
  }

  /** Poll on an interval; returns a stop() function. Errors go to onError. */
  function start(intervalMs = 30_000, onError = () => {}) {
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      try { await pollOnce(); } catch (err) { onError(err); }
      if (!stopped) timer = setTimeout(tick, intervalMs);
    };
    let timer = setTimeout(tick, 0);
    return () => { stopped = true; clearTimeout(timer); };
  }

  return { pollOnce, start, seenKeys: () => [...seen] };
}

/** fetchState backed by a dashboard /api/state URL. */
export function stateFetcherFromUrl(stateUrl, fetchImpl = globalThis.fetch) {
  if (!stateUrl) throw new Error("stateFetcherFromUrl: stateUrl is required.");
  return async () => {
    const res = await fetchImpl(stateUrl);
    if (!res.ok) throw new Error(`GET ${stateUrl} failed: HTTP ${res.status}`);
    return res.json();
  };
}

/** fetchState backed by an SDK LeashClient (RPC reads, no dashboard). */
export function stateFetcherFromClient(client, paymentsLimit = 50) {
  return async () => {
    const [state, payments] = await Promise.all([
      client.getState(), client.getPayments(paymentsLimit),
    ]);
    return { ...state, payments };
  };
}
