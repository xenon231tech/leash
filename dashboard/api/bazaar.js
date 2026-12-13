// x402 Bazaar discovery proxy (Coinbase CDP, public, no key).
// Stellar listings settle on pubnet only — read-only discovery here;
// the testnet vault cannot pay them. Labeled as such in the UI.
export default async function handler(req, res) {
  const q = String(req.query?.q ?? "weather").slice(0, 80);
  try {
    const url = "https://api.cdp.coinbase.com/platform/v2/x402/discovery/search?query=" +
      encodeURIComponent(q) + "&network=" + encodeURIComponent("stellar:pubnet") + "&limit=12";
    const r = await fetch(url, { headers: { accept: "application/json" } });
    if (!r.ok) throw new Error("bazaar HTTP " + r.status);
    const data = await r.json();
    const items = (data.resources ?? []).map((it) => {
      const accept = (it.accepts ?? []).find(a => a.network === "stellar:pubnet") ?? (it.accepts ?? [])[0] ?? {};
      return {
        resource: it.resource, description: it.description ?? "", serviceName: it.serviceName ?? null,
        network: accept.network ?? null, scheme: accept.scheme ?? null,
        amountStroops: accept.amount ?? null,
        amountUsdc: accept.amount ? (Number(accept.amount) / 1e7).toString() : null,
        asset: accept.asset ?? null, payTo: accept.payTo ?? null,
        lastUpdated: it.lastUpdated ?? null,
      };
    }).filter(i => i.network === "stellar:pubnet");
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "public, s-maxage=120, stale-while-revalidate=600");
    res.status(200).send(JSON.stringify({ source: "Coinbase x402 Bazaar discovery (public)", network: "stellar:pubnet", note: "Read-only discovery. Stellar Bazaar listings settle on pubnet; this testnet vault cannot pay them.", query: q, items }));
  } catch (err) {
    res.status(502).json({ error: "bazaar discovery failed", detail: String(err?.message ?? err) });
  }
}
