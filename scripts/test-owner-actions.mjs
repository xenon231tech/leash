// Owner-action tests: unit (amount parsing/validation) + headless
// browser harness (mock Varial sign + mock RPC) driving deposit,
// withdraw, set_policy_v3, revoke, approve/reject payment,
// set_merchant_category, create_vault, the demo-deposit context
// guard, and the approval inbox (mock state, labeled) at 390px and
// 1280px, incl. Indonesian decimal comma and the non-owner guard.
// Screenshots to /tmp (owner console, menu open, approval inbox).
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

// ---- unit: phase 7 v3 validation + context guard ----
const v3 = { ...inputs, perTxCap: "0,50", dailyCap: "5", approvalThreshold: "0,10",
  hoursEnabled: true, startHour: "9", endHour: "17",
  categoryCaps: [{ category: "api", cap: "1,00" }], expiryDays: 30 };
const v3ok = core.validateAction("set_policy_v3", v3, OWNER, OWNER);
check("validate set_policy_v3 ok", v3ok.approvalThresholdStroops === 1000000n &&
  v3ok.startHour === 9 && v3ok.categoryCaps[0].dailyCapStroops === 10000000n);
check("validate threshold 0 disables",
  core.validateAction("set_policy_v3", { ...v3, approvalThreshold: "0" }, OWNER, OWNER)
    .approvalThresholdStroops === 0n);
check("validate threshold empty disables",
  core.validateAction("set_policy_v3", { ...v3, approvalThreshold: "" }, OWNER, OWNER)
    .approvalThresholdStroops === 0n);
for (const [name, bad, re] of [
  ["threshold >= per-tx", { ...v3, approvalThreshold: "0,50" }, /below the per-tx cap/],
  ["hour 24", { ...v3, endHour: "24" }, /0 to 23/],
  ["hours start=end", { ...v3, endHour: "9" }, /real window/],
  ["bad category", { ...v3, categoryCaps: [{ category: "9api", cap: "1" }] }, /invalid/],
  ["category cap > daily", { ...v3, categoryCaps: [{ category: "api", cap: "6" }] }, /daily cap/],
  ["duplicate category", { ...v3, categoryCaps: [{ category: "api", cap: "1" }, { category: "api", cap: "2" }] }, /twice/],
]) {
  let msg = "";
  try { core.validateAction("set_policy_v3", bad, OWNER, OWNER); } catch (e) { msg = e.message; }
  check(`validate set_policy_v3 ${name} blocked`, re.test(msg), msg.slice(0, 70));
}
check("validate approve_payment ok",
  core.validateAction("approve_payment", { pendingId: "3" }, OWNER, OWNER).pendingId === 3n);
for (const a of ["approve_payment", "reject_payment", "set_merchant_category", "set_policy_v3"]) {
  let msg = "";
  try {
    core.validateAction(a, { ...v3, pendingId: "1", merchant: MERCHANT, category: "api" }, AGENT, OWNER);
  } catch (e) { msg = e.message; }
  check(`validate ${a} non-owner blocked`, /owner-only/.test(msg), msg.slice(0, 60));
}
let idMsg = "";
try { core.validateAction("reject_payment", { pendingId: "0" }, OWNER, OWNER); }
catch (e) { idMsg = e.message; }
check("validate pending id 0 blocked", /positive whole number/.test(idMsg));
check("validate set_merchant_category clear ok",
  core.validateAction("set_merchant_category", { merchant: MERCHANT, category: "" }, OWNER, OWNER)
    .category === null);
check("validate create_vault defaults",
  core.validateAction("create_vault", {}, AGENT, AGENT).wasmHash === core.VAULT_WASM_HASH);
let demoMsg = "";
try { core.validateAction("deposit", inputs, AGENT, OWNER, { isDemoVault: true }); }
catch (e) { demoMsg = e.message; }
check("context guard: non-owner demo deposit blocked",
  /shared demo vault/.test(demoMsg) && /Create my vault/.test(demoMsg), demoMsg.slice(0, 70));
check("context guard: demo owner deposit ok",
  core.validateAction("deposit", inputs, OWNER, OWNER, { isDemoVault: true }).amountStroops === 50000000n);
check("context guard: own-vault deposit ok",
  core.validateAction("deposit", inputs, AGENT, AGENT, { isDemoVault: false }).amountStroops === 50000000n);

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
        localStorage.removeItem("leash.myVault");
        document.getElementById("ctxDemoBtn").click();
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
          simulateTransaction: async () => ({ result: {
            retval: window.StellarSdk.xdr.ScVal.scvVec([]) } }),
          getTransaction: async () => ({ status: "SUCCESS",
            returnValue: window.StellarSdk.Address.fromString(
              "CCB7AXRO3SG6YB657HZZV67ZCEVEQCUWHGJZOGXCTKUFORHL5I3HPUPS").toScVal() }),
        };
        return { wallet: document.getElementById("walletState").textContent,
                 sdk: typeof window.StellarSdk?.TransactionBuilder };
      })()`);
      check(`${width}px connect+vendor sdk`, /Connected/.test(setup.wallet) && setup.sdk === "function",
        setup.wallet);

      for (const action of ["deposit", "set_policy_v3", "revoke", "withdraw", "set_merchant_category"]) {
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

      // Approval inbox with MOCK state (labeled): render, approve, reject.
      const inbox = await evaluate(`(async () => {
        window.__leashRenderState({
          network: "stellar:testnet",
          vault: "CAWJ66U4JJI3U4FB5O4RTOTUCA7NRAL74QZWU7Y7LMDACHUPYI5Y6WZR",
          vaultVersion: 3, owner: "${OWNER}", balanceUsdc: "4.35",
          agents: [], agentCount: 0, latestLedger: 1, readAt: new Date().toISOString(),
          payments: [], eurcVault: null, merchantCategories: {},
          pendingApprovals: [{ id: "7", agent: "${AGENT}", merchant: "${MERCHANT}",
            amountUsdc: "0.20", amountStroops: "2000000",
            createdAt: 1760000000, expiresAt: 4102444800, status: "Pending" }],
        });
        const rowText = document.getElementById("inboxList").textContent;
        document.getElementById("ownerStatus").textContent = "";
        document.querySelector('[data-pending-action="approve_payment"]').click();
        for (let i = 0; i < 40; i++) {
          if (/Approve payment (confirmed|failed)/.test(document.getElementById("ownerStatus").textContent)) break;
          await new Promise(r => setTimeout(r, 250));
        }
        const approveStatus = document.getElementById("ownerStatus").textContent;
        const approveLink = document.querySelector("#ownerStatus a")?.textContent ?? "";
        document.getElementById("ownerStatus").textContent = "";
        document.querySelector('[data-pending-action="reject_payment"]').click();
        for (let i = 0; i < 40; i++) {
          const t = document.getElementById("ownerStatus").textContent;
          if (/Reject payment confirmed|failed/.test(t)) break;
          await new Promise(r => setTimeout(r, 250));
        }
        return { rowText, approveStatus, approveLink,
                 rejectStatus: document.getElementById("ownerStatus").textContent,
                 overflowX: document.documentElement.scrollWidth > window.innerWidth + 1 };
      })()`);
      check(`${width}px approval inbox mock render+approve+reject`,
        /Request #7/.test(inbox.rowText) && /Approve payment confirmed/.test(inbox.approveStatus) &&
        /View on explorer/.test(inbox.approveLink) &&
        /Reject payment confirmed/.test(inbox.rejectStatus) && !inbox.overflowX,
        inbox.approveStatus.split("\n")[0]);
      await evaluate(`document.getElementById("approvalInbox").scrollIntoView()`);
      await sleep(600);
      const inboxShot = await cdp("Page.captureScreenshot", { format: "png" });
      writeFileSync(`/tmp/leash-inbox-${width}.png`, Buffer.from(inboxShot.result.data, "base64"));
      console.log(`screenshot /tmp/leash-inbox-${width}.png (mock pending state)`);

      // Create my vault (mock RPC returns a contract id) -> context switches.
      const created = await evaluate(`(async () => {
        document.getElementById("ownerStatus").textContent = "";
        document.querySelector('[data-action="create_vault"]').click();
        for (let i = 0; i < 40; i++) {
          if (/Create my vault (confirmed|failed)/.test(document.getElementById("ownerStatus").textContent)) break;
          await new Promise(r => setTimeout(r, 250));
        }
        return { status: document.getElementById("ownerStatus").textContent,
                 banner: document.getElementById("vaultBanner").textContent,
                 minePressed: document.getElementById("ctxMineBtn").getAttribute("aria-pressed"),
                 stored: localStorage.getItem("leash.myVault") };
      })()`);
      check(`${width}px create vault + context switch`,
        /Create my vault confirmed/.test(created.status) && /YOUR box/.test(created.banner) &&
        created.minePressed === "true" && /CCB7AXRO/.test(created.stored ?? ""),
        created.banner.slice(0, 70));

      // Context guard: back on Demo, non-owner deposit blocked pre-sign.
      const guard = await evaluate(`(async () => {
        document.getElementById("ctxDemoBtn").click();
        window.__LEASH_WALLET_API__.requestAccess = async () => ({ address: "${AGENT}" });
        document.getElementById("connectBtn").click();
        for (let i = 0; i < 30; i++) {
          if (document.getElementById("walletState").textContent.includes("${AGENT}".slice(0, 6))) break;
          await new Promise(r => setTimeout(r, 250));
        }
        const before = window.__signed.length;
        document.getElementById("amountInput").value = "5";
        document.querySelector('[data-action="deposit"]').click();
        await new Promise(r => setTimeout(r, 700));
        return { status: document.getElementById("ownerStatus").textContent,
                 signedDelta: window.__signed.length - before,
                 banner: document.getElementById("vaultBanner").textContent };
      })()`);
      check(`${width}px demo deposit guard non-owner`,
        /shared demo vault/.test(guard.status) && guard.signedDelta === 0 &&
        /putting your money in is blocked/.test(guard.banner),
        guard.status.slice(0, 80));

      // Menu open screenshot + no horizontal overflow.
      await evaluate(`window.scrollTo(0, 0); document.getElementById("menuBtn").click()`);
      await sleep(600);
      const menu = await evaluate(`({
        open: document.getElementById("menuOverlay").classList.contains("open"),
        overflowX: document.documentElement.scrollWidth > window.innerWidth + 1 })`);
      check(`${width}px menu open`, menu.open && !menu.overflowX);
      const menuShot = await cdp("Page.captureScreenshot", { format: "png" });
      writeFileSync(`/tmp/leash-menu-${width}.png`, Buffer.from(menuShot.result.data, "base64"));
      console.log(`screenshot /tmp/leash-menu-${width}.png`);
      await evaluate(`document.getElementById("menuBtn").click()`);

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
