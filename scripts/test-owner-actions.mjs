// Owner-action tests: unit (amount parsing/validation) + headless
// browser harness (mock Varial sign + mock RPC) driving deposit,
// withdraw, set_policy, revoke at 390px and 1280px, incl. Indonesian
// decimal comma and the non-owner guard. Screenshots to /tmp.
//   node scripts/test-owner-actions.mjs
import { spawn } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";

createRequire(import.meta.url)("../dashboard/owner-core.js");
const core = globalThis.LeashOwnerCore; // dashboard/ is type:module; core attaches to globalThis
const OWNER = "GDOEW2OAKV7O5ROZJ3AOCA3W7XJJ3FKBI2BXI57L2UCLHJEKHDAKNEKV";
const AGENT = "GDG74QDZXYPBAT67YBKK7VDHYGTEZBSIWDWKWZKTLFT4OZ6G76YBTU2M";
const MERCHANT = "GC5V3LZ2OM4SMLSOPTAQZEOELLB5R4KGR5PUEZ5UUHG43J6XGCE7TYWD";
let failures = 0;
const check = (name, cond, extra = "") => {
  if (!cond) failures++;
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${extra ? " — " + extra : ""}`);
};

// ---- unit: parsing ----
const P = core.parseAmountToStroops;
check('parse "0,10"', P("0,10") === 1000000n);
check('parse "0.10"', P("0.10") === 1000000n);
check('parse "5"', P("5") === 50000000n);
check('parse "1.000,50"', P("1.000,50") === 10005000000n);
check('parse "1,000.50"', P("1,000.50") === 10005000000n);
check('parse " 2,5 "', P(" 2,5 ") === 25000000n);
for (const bad of ["", "0", "0,00", "-1", "abc", "1,2,3", "0.12345678", "1..2"]) {
  let threw = false;
  try { P(bad); } catch (e) { threw = e.friendly === true; }
  check(`parse rejects "${bad}"`, threw);
}
// ---- unit: validation / owner guard ----
const inputs = { amount: "5", perTxCap: "0,10", dailyCap: "5", agent: AGENT, allowlist: MERCHANT };
check("validate deposit non-owner ok",
  core.validateAction("deposit", inputs, AGENT, OWNER).amountStroops === 50000000n);
for (const a of ["withdraw", "set_policy", "revoke"]) {
  let msg = "";
  try { core.validateAction(a, inputs, AGENT, OWNER); } catch (e) { msg = e.message; }
  check(`validate ${a} non-owner blocked`, /owner-only/.test(msg), msg.slice(0, 60));
}
check("validate set_policy owner ok",
  core.validateAction("set_policy", inputs, OWNER, OWNER).perTxCapStroops === 1000000n);
let capMsg = "";
try {
  core.validateAction("set_policy", { ...inputs, perTxCap: "6" }, OWNER, OWNER);
} catch (e) { capMsg = e.message; }
check("validate per-tx > daily blocked", /cannot be higher/.test(capMsg));

// ---- browser harness ----
function findChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const cache = join(homedir(), ".cache/ms-playwright");
  if (existsSync(cache)) {
    for (const dir of readdirSync(cache).filter((d) => d.startsWith("chromium"))) {
      for (const c of [
        join(cache, dir, "chrome-headless-shell-linux64/chrome-headless-shell"),
        join(cache, dir, "chrome-linux/chrome"),
      ]) if (existsSync(c)) return c;
    }
  }
  return "chromium";
}
const PORT = 4024, CDP_PORT = 9334;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function browserTests() {
  const server = spawn("node", ["dashboard/server.mjs"], {
    env: { ...process.env, DASHBOARD_PORT: String(PORT) }, stdio: "ignore",
  });
  const chrome = spawn(findChrome(), [
    "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${CDP_PORT}`,
    "--remote-debugging-address=127.0.0.1",
    `--user-data-dir=/tmp/leash-owner-test-${process.pid}`, "about:blank",
  ], { stdio: "ignore" });
  try {
    for (let i = 0; i < 50; i++) {
      try { if ((await fetch(`http://127.0.0.1:${PORT}/`)).ok) break; } catch {}
      await sleep(200);
    }
    for (let i = 0; i < 50; i++) {
      try { if ((await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).ok) break; } catch {}
      await sleep(200);
    }
    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    const page = targets.find((t) => t.type === "page") ?? targets[0];
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r) => ws.on("open", r));
    let id = 0;
    const pending = new Map();
    ws.on("message", (d) => {
      const m = JSON.parse(d);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    });
    const cdp = (method, params = {}) => new Promise((resolve) => {
      const mid = ++id; pending.set(mid, resolve);
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
    const evaluate = async (expression) => {
      const res = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (res.result?.exceptionDetails)
        throw new Error(JSON.stringify(res.result.exceptionDetails).slice(0, 500));
      return res.result?.result?.value;
    };
    await cdp("Page.enable"); await cdp("Runtime.enable");

    for (const width of [390, 1280]) {
      await cdp("Emulation.setDeviceMetricsOverride", {
        width, height: width === 390 ? 844 : 900, deviceScaleFactor: 1, mobile: width === 390,
      });
      await cdp("Page.navigate", { url: `http://127.0.0.1:${PORT}/#console` });
      for (let i = 0; i < 40; i++) {
        await sleep(500);
        const ready = await evaluate(
          `Boolean(window.__leashWalletReady && window.LeashOwnerCore && document.getElementById("connectBtn"))`,
        ).catch(() => false);
        if (ready) break;
        if (i === 39) throw new Error("dashboard did not load");
      }
      // Mock Varial (owner) + mock RPC; real vendored SDK builds the tx.
      const setup = await evaluate(`(async () => {
        window.__signed = [];
        window.__LEASH_WALLET_API__ = {
          isConnected: async () => ({ isConnected: true }),
          requestAccess: async () => ({ address: "${OWNER}" }),
          getNetworkDetails: async () => ({ network: "TESTNET",
            networkPassphrase: "Test SDF Network ; September 2015" }),
          signTransaction: async (xdr) => { window.__signed.push(xdr); return { signedTxXdr: xdr }; },
        };
        document.getElementById("connectBtn").click();
        for (let i = 0; i < 30 && !document.getElementById("walletState").textContent.includes("Connected"); i++)
          await new Promise(r => setTimeout(r, 250));
        // preload vendored SDK so mock RPC can build an Account
        await new Promise((res, rej) => { const el = document.createElement("script");
          el.src = "/vendor/stellar-sdk.min.js"; el.onload = res; el.onerror = rej;
          document.head.appendChild(el); });
        window.__LEASH_RPC__ = {
          getAccount: async (a) => new window.StellarSdk.Account(a, "100"),
          prepareTransaction: async (tx) => tx,
          sendTransaction: async () => ({ status: "PENDING", hash: "ab".repeat(32) }),
          getTransaction: async () => ({ status: "SUCCESS" }),
        };
        return { wallet: document.getElementById("walletState").textContent,
                 sdk: typeof window.StellarSdk?.TransactionBuilder };
      })()`);
      check(`${width}px connect+vendor sdk`, /Connected/.test(setup.wallet) && setup.sdk === "function",
        setup.wallet);

      for (const action of ["deposit", "set_policy", "revoke", "withdraw"]) {
        const res = await evaluate(`(async () => {
          document.getElementById("amountInput").value = "5";
          document.getElementById("perTxInput").value = "0,10";
          document.getElementById("dailyInput").value = "5";
          document.getElementById("ownerStatus").textContent = "";
          document.querySelector('[data-action="${action}"]').click();
          for (let i = 0; i < 40; i++) {
            const t = document.getElementById("ownerStatus").textContent;
            if (/confirmed|failed|rejected/.test(t)) break;
            await new Promise(r => setTimeout(r, 250));
          }
          return { status: document.getElementById("ownerStatus").textContent,
                   signed: window.__signed.length,
                   overflowX: document.documentElement.scrollWidth > window.innerWidth + 1 };
        })()`);
        check(`${width}px action ${action}`, /confirmed/.test(res.status) && !res.overflowX,
          res.status.split("\n")[0]);
      }

      // Invalid amount: clear error, no signing.
      const bad = await evaluate(`(async () => {
        const before = window.__signed.length;
        document.getElementById("amountInput").value = "abc";
        document.querySelector('[data-action="deposit"]').click();
        await new Promise(r => setTimeout(r, 600));
        return { status: document.getElementById("ownerStatus").textContent,
                 signedDelta: window.__signed.length - before };
      })()`);
      check(`${width}px invalid amount blocked pre-sign`,
        /looks invalid/.test(bad.status) && bad.signedDelta === 0, bad.status);

      // Screenshot owner console state.
      await evaluate(`document.getElementById("console").scrollIntoView()`);
      await sleep(600);
      const shot = await cdp("Page.captureScreenshot", { format: "png" });
      const path = `/tmp/leash-owner-${width}.png`;
      writeFileSync(path, Buffer.from(shot.result.data, "base64"));
      console.log(`screenshot ${path}`);
    }
    ws.close();
  } finally {
    server.kill(); chrome.kill();
  }
}

await browserTests();
console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASS");
process.exitCode = failures ? 1 : 0;
