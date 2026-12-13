// Leash dashboard server: static landing/app + live testnet state API.
// Read-only chain access (no secrets). Owner actions happen in the
// browser via Varial (formerly Freighter) signing; this server never holds keys.
// API routes mirror the Vercel serverless handlers in dashboard/api/
// (state, policy, payments, reputation, docs, bazaar) so local runs
// exercise the exact public API code.
//
//   node dashboard/server.mjs        # http://localhost:4022
import { createServer } from "node:http";
import { readFileSync } from "node:fs";

const PORT = process.env.DASHBOARD_PORT ?? 4022;
const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const API_ROUTES = {
  "/api/state": "./api/state.js",
  "/api/policy": "./api/policy.js",
  "/api/payments": "./api/payments.js",
  "/api/reputation": "./api/reputation.js",
  "/api/docs": "./api/docs.js",
  "/api/bazaar": "./api/bazaar.js",
};
const handlers = {};
for (const [route, file] of Object.entries(API_ROUTES))
  handlers[route] = (await import(file)).default;

/** Adapt a node:http req/res pair to the Vercel handler shape. */
async function runHandler(handler, req, res, url) {
  const query = Object.fromEntries(url.searchParams);
  let code = 200;
  const headers = { "content-type": "application/json" };
  const shim = {
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    status(c) { code = c; return this; },
    send(body) { res.writeHead(code, headers); res.end(body); },
    json(obj) { res.writeHead(code, headers); res.end(JSON.stringify(obj)); },
  };
  await handler({ method: req.method, query, headers: req.headers }, shim);
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (handlers[url.pathname])
      return await runHandler(handlers[url.pathname], req, res, url);
    const staticTypes = { "/owner-core.js": "text/javascript", "/phase9-core.js": "text/javascript",
      "/vendor/stellar-sdk.min.js": "text/javascript",
      "/sw.js": "text/javascript", "/manifest.webmanifest": "application/manifest+json", "/icon.svg": "image/svg+xml" };
    if (staticTypes[url.pathname]) {
      const file = new URL("." + url.pathname, import.meta.url);
      res.writeHead(200, { "content-type": staticTypes[url.pathname] + "; charset=utf-8" });
      return res.end(readFileSync(file));
    }
    if (url.pathname === "/" || url.pathname === "/index.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(html);
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  } catch (err) {
    res.writeHead(502, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "chain read failed", detail: String(err?.message ?? err) }));
  }
}).listen(PORT, () => {
  console.log(`leash dashboard on http://localhost:${PORT}`);
});
