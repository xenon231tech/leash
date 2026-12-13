// Mocked-provider harness for the Varial (formerly Freighter) owner
// console connect flow. Headless Chromium via CDP; no real extension.
//
//   node scripts/test-wallet-connect.mjs
//
// Scenarios (each at 390px and 1280px): no extension, old API
// (setAllowed+getPublicKey+getNetwork), new Varial API
// (requestAccess+getNetworkDetails), default-export module shape
// (the esm.sh bug), wrong network, user rejected, API mismatch,
// success showing address. Also asserts status/wallet lines never
// overlap and the page has no horizontal overflow.
// Requires: dashboard server deps (root npm install) + a Chromium
// binary (CHROME_BIN env, else Playwright headless shell cache).
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";

const ADDR = "GDOEW2OAKV7O5ROZJ3AOCA3W7XJJ3FKBI2BXI57L2UCLHJEKHDAKNEKV";
const PORT = 4023;
const CDP_PORT = 9333;

function findChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const cache = join(homedir(), ".cache/ms-playwright");
  if (existsSync(cache)) {
    for (const dir of readdirSync(cache).filter((d) => d.startsWith("chromium"))) {
      const candidates = [
        join(cache, dir, "chrome-headless-shell-linux64/chrome-headless-shell"),
        join(cache, dir, "chrome-linux/chrome"),
      ];
      for (const c of candidates) if (existsSync(c)) return c;
    }
  }
  return "chromium";
}

const SCENARIOS = [
  {
    name: "no-extension",
    mock: `{ isConnected: async () => ({ isConnected: false }),
             requestAccess: async () => ({ address: "${ADDR}" }) }`,
    expectStatus: /not detected/i,
    expectWallet: /not connected/i,
  },
  {
    name: "old-api",
    mock: `{ isConnected: async () => ({ isConnected: true }),
             setAllowed: async () => ({ isAllowed: true }),
             getPublicKey: async () => "${ADDR}",
             getNetwork: async () => ({ network: "TESTNET", networkPassphrase: "Test SDF Network ; September 2015" }),
             signTransaction: async (xdr) => xdr }`,
    expectStatus: /Wallet connected/i,
    expectWallet: /Connected GDOEW2.*TESTNET/i,
  },
  {
    name: "new-varial-api",
    mock: `{ isConnected: async () => ({ isConnected: true }),
             requestAccess: async () => ({ address: "${ADDR}" }),
             getNetworkDetails: async () => ({ network: "TESTNET", networkPassphrase: "Test SDF Network ; September 2015" }),
             signTransaction: async () => ({ signedTxXdr: "AAAA" }) }`,
    expectStatus: /Wallet connected/i,
    expectWallet: /Connected GDOEW2.*TESTNET/i,
  },
  {
    name: "default-export-shape",
    mock: `{ default: { isConnected: async () => ({ isConnected: true }),
             requestAccess: async () => ({ address: "${ADDR}" }),
             getNetwork: async () => ({ network: "TESTNET", networkPassphrase: "Test SDF Network ; September 2015" }) } }`,
    expectStatus: /Wallet connected/i,
    expectWallet: /Connected GDOEW2/i,
  },
  {
    name: "wrong-network",
    mock: `{ isConnected: async () => ({ isConnected: true }),
             requestAccess: async () => ({ address: "${ADDR}" }),
             getNetworkDetails: async () => ({ network: "PUBLIC", networkPassphrase: "Public Global Stellar Network ; September 2015" }) }`,
    expectStatus: /not on Testnet/i,
    expectWallet: /switch Varial to Testnet/i,
  },
  {
    name: "rejected",
    mock: `{ isConnected: async () => ({ isConnected: true }),
             requestAccess: async () => ({ address: "", error: { message: "User rejected the request" } }) }`,
    expectStatus: /rejected in Varial/i,
    expectWallet: /not connected/i,
  },
  {
    name: "api-mismatch",
    mock: `{ somethingElse: async () => ({}) }`,
    expectStatus: /API mismatch/i,
    expectWallet: /not connected/i,
  },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const server = spawn("node", ["dashboard/server.mjs"], {
    env: { ...process.env, DASHBOARD_PORT: String(PORT) },
    stdio: "ignore",
  });
  const chrome = spawn(findChrome(), [
    "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${CDP_PORT}`,
    "--remote-debugging-address=127.0.0.1",
    `--user-data-dir=/tmp/leash-wallet-test-${process.pid}`, "about:blank",
  ], { stdio: "ignore" });
  try {
    for (let i = 0; i < 50; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${PORT}/`);
        if (r.ok) break;
      } catch {}
      await sleep(200);
    }
    for (let i = 0; i < 50; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
        if (r.ok) break;
      } catch {}
      await sleep(200);
    }
    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    const page = targets.find((t) => t.type === "page") ?? targets[0];
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r) => ws.on("open", r));
    let id = 0;
    const pending = new Map();
    ws.on("message", (data) => {
      const msg = JSON.parse(data);
      if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    });
    const cdp = (method, params = {}) =>
      new Promise((resolve) => {
        const mid = ++id;
        pending.set(mid, resolve);
        ws.send(JSON.stringify({ id: mid, method, params }));
      });
    const evaluate = async (expression) => {
      const res = await cdp("Runtime.evaluate", {
        expression, awaitPromise: true, returnByValue: true,
      });
      if (res.result?.exceptionDetails)
        throw new Error(JSON.stringify(res.result.exceptionDetails).slice(0, 400));
      return res.result?.result?.value;
    };

    await cdp("Page.enable");
    await cdp("Runtime.enable");
    let failures = 0;
    for (const width of [390, 1280]) {
      await cdp("Emulation.setDeviceMetricsOverride", {
        width, height: width === 390 ? 844 : 900, deviceScaleFactor: 1, mobile: width === 390,
      });
      for (const sc of SCENARIOS) {
        await cdp("Page.navigate", { url: `http://127.0.0.1:${PORT}/#console` });
        for (let i = 0; i < 40; i++) {
          await sleep(500);
          const ready = await evaluate(
            `document.readyState + ":" + Boolean(document.getElementById("connectBtn") && window.__leashWalletReady) + ":" + location.href`,
          ).catch(() => "err");
          if (String(ready).includes(":true:")) break;
          if (i === 39) throw new Error("dashboard did not load, readyState=" + ready);
        }
        const result = await evaluate(`(async () => {
          window.__LEASH_WALLET_API__ = ${sc.mock};
          document.getElementById("connectBtn").click();
          for (let i = 0; i < 20 && !document.getElementById("ownerStatus").textContent; i++)
            await new Promise(r => setTimeout(r, 250));
          await new Promise(r => setTimeout(r, 300));
          const rect = (el) => { const b = el.getBoundingClientRect();
            return { top: b.top, bottom: b.bottom, left: b.left, right: b.right }; };
          const wallet = rect(document.getElementById("walletState"));
          const statusEl = rect(document.getElementById("ownerStatus"));
          const btn = rect(document.getElementById("connectBtn"));
          const overlaps = (a, b) => a.top < b.bottom && b.top < a.bottom &&
            a.left < b.right && b.left < a.right;
          return {
            walletText: document.getElementById("walletState").textContent,
            statusText: document.getElementById("ownerStatus").textContent,
            overlap: overlaps(wallet, statusEl) || overlaps(btn, statusEl),
            overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
          };
        })()`);
        const ok =
          sc.expectStatus.test(result.statusText) &&
          sc.expectWallet.test(result.walletText) &&
          !result.overlap && !result.overflowX;
        if (!ok) failures++;
        console.log(
          `${ok ? "PASS" : "FAIL"} ${width}px ${sc.name}: wallet="${result.walletText}" ` +
          `status="${result.statusText}" overlap=${result.overlap} overflowX=${result.overflowX}`,
        );
      }
    }
    ws.close();
    console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASS");
    process.exitCode = failures ? 1 : 0;
  } finally {
    server.kill();
    chrome.kill();
  }
}

await main();
