// Desktop UX screenshots: 1280/1440/1920, all tabs, EN dark + ID light.
// Asserts zero horizontal overflow at every width. Serves dashboard locally
// (live testnet state), drives headless Chrome via CDP.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";

const OUT = process.env.SHOT_DIR || "/tmp/leash-desktop";
mkdirSync(OUT, { recursive: true });
function findChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const cache = join(homedir(), ".cache/ms-playwright");
  if (existsSync(cache)) for (const dir of readdirSync(cache).filter(d => d.startsWith("chromium")))
    for (const c of [join(cache, dir, "chrome-headless-shell-linux64/chrome-headless-shell"),
                     join(cache, dir, "chrome-linux/chrome")]) if (existsSync(c)) return c;
  return "chromium";
}
const PORT = 4035, CDP = 9340;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const server = spawn("node", ["dashboard/server.mjs"], { env: { ...process.env, DASHBOARD_PORT: String(PORT) }, stdio: "ignore" });
const chrome = spawn(findChrome(), ["--no-sandbox", "--disable-gpu", `--remote-debugging-port=${CDP}`,
  "--remote-debugging-address=127.0.0.1", `--user-data-dir=/tmp/leash-desktop-${process.pid}`, "about:blank"], { stdio: "ignore" });
try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/`)).ok) break; } catch {} await sleep(200); }
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://127.0.0.1:${CDP}/json/list`)).ok) break; } catch {} await sleep(200); }
  const targets = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json();
  const page = targets.find(t => t.type === "page") ?? targets[0];
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => ws.on("open", r));
  let id = 0; const pending = new Map();
  ws.on("message", d => { const m = JSON.parse(d); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
  const cdp = (method, params = {}) => new Promise(res => { const mid = ++id; pending.set(mid, res); ws.send(JSON.stringify({ id: mid, method, params })); });
  const evaluate = async (expression) => {
    const res = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (res.result?.exceptionDetails) throw new Error(JSON.stringify(res.result.exceptionDetails).slice(0, 400));
    return res.result?.result?.value;
  };
  const shot = async (name) => {
    const res = await cdp("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(OUT, `${name}.png`), Buffer.from(res.result.data, "base64"));
    console.log("screenshot", join(OUT, `${name}.png`));
  };
  await cdp("Page.enable"); await cdp("Runtime.enable");
  for (const width of [1280, 1440, 1920]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp("Page.navigate", { url: `http://127.0.0.1:${PORT}/` });
    await sleep(6000);
    for (let i = 0; i < 40; i++) {
      if (await evaluate("document.getElementById('policyStatus').textContent.includes('active')")) break;
      await sleep(500);
    }
    const overflow = await evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth");
    console.log(width, "horizontal overflow px:", overflow);
    if (overflow > 1) throw new Error(`horizontal overflow at ${width}px: ${overflow}`);
    for (const v of ["home", "vault", "activity", "more"]) {
      await evaluate(`document.querySelector('[data-view="${v}"]').click()`);
      await sleep(700);
      const st = await evaluate(`({h:document.documentElement.scrollHeight,
        pressed:document.querySelector('[data-view="${v}"]').getAttribute('aria-pressed'),
        overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth})`);
      console.log(width, "tab", v, JSON.stringify(st));
      if (st.pressed !== "true") throw new Error("tab not active " + v);
      if (st.overflow > 1) throw new Error(`overflow tab ${v} at ${width}`);
      await shot(`${v}-${width}`);
    }
    // ID + light on home and vault
    await evaluate("document.getElementById('themeBtn').click(); document.getElementById('langBtn').click()");
    await sleep(700);
    await evaluate("document.querySelector('[data-view=\"home\"]').click()");
    await sleep(500); await shot(`id-light-home-${width}`);
    await evaluate("document.querySelector('[data-view=\"vault\"]').click()");
    await sleep(500); await shot(`id-light-vault-${width}`);
    await evaluate("localStorage.removeItem('leash.theme'); localStorage.removeItem('leash.lang')");
  }
  ws.close();
  console.log("DESKTOP SCREENSHOTS OK");
} finally { server.kill(); chrome.kill(); }
