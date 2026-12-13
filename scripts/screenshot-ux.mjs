// Phase 9 dashboard screenshots (390/1280): simplified hero, menu,
// how-it-works, simulation (after replay click), human mode, reports/
// reputation, owner console + v5 panel, Indonesian hero/how/console.
// Zero horizontal overflow is asserted at both widths.
// Serves dashboard locally (live testnet state), drives headless Chrome via CDP.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";

function findChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const cache = join(homedir(), ".cache/ms-playwright");
  if (existsSync(cache)) for (const dir of readdirSync(cache).filter(d => d.startsWith("chromium")))
    for (const c of [join(cache, dir, "chrome-headless-shell-linux64/chrome-headless-shell"),
                     join(cache, dir, "chrome-linux/chrome")]) if (existsSync(c)) return c;
  return "chromium";
}
const PORT = 4034, CDP = 9339;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const server = spawn("node", ["dashboard/server.mjs"], { env: { ...process.env, DASHBOARD_PORT: String(PORT) }, stdio: "ignore" });
const chrome = spawn(findChrome(), ["--no-sandbox", "--disable-gpu", `--remote-debugging-port=${CDP}`,
  "--remote-debugging-address=127.0.0.1", `--user-data-dir=/tmp/leash-ux-after-${process.pid}`, "about:blank"], { stdio: "ignore" });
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
    writeFileSync(`/tmp/leash-ux-after-${name}.png`, Buffer.from(res.result.data, "base64"));
    console.log("screenshot", `/tmp/leash-ux-after-${name}.png`);
  };
  await cdp("Page.enable"); await cdp("Runtime.enable");
  for (const width of [390, 1280]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height: width === 390 ? 844 : 900, deviceScaleFactor: 1, mobile: width === 390 });
    await cdp("Page.navigate", { url: `http://127.0.0.1:${PORT}/` });
    await sleep(6000);
    const overflow = await evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth");
    console.log(width, "horizontal overflow px:", overflow);
    if (overflow > 1) console.log(await evaluate(`[...document.querySelectorAll('*')].filter(e=>e.getBoundingClientRect().right>document.documentElement.clientWidth+1).slice(0,12).map(e=>e.tagName+'.'+e.className+'#'+e.id+' right='+Math.round(e.getBoundingClientRect().right)).join(' | ')`));
    if (overflow > 1) throw new Error(`horizontal overflow at ${width}px: ${overflow}`);
    await shot(`hero-${width}`);
    await evaluate("document.getElementById('menuBtn').click()");
    await sleep(600); await shot(`menu-${width}`);
    await evaluate("document.getElementById('menuBtn').click()");
    // wait for live state (simulation replays real payments)
    for (let i = 0; i < 40; i++) {
      if (await evaluate("document.getElementById('policyStatus').textContent.includes('active')")) break;
      await sleep(500);
    }
    const ux = await evaluate(`({viewport:document.querySelector('meta[name=viewport]').content,
      inputFont:getComputedStyle(document.getElementById('amountInput')).fontSize,
      moreHidden:document.getElementById('moreView').hidden, homeHeight:document.documentElement.scrollHeight, tabs:[...document.querySelectorAll('.app-tabs button')].map(b=>b.textContent.trim()),
      primary:document.querySelector('.big-cta').textContent.trim(),
      stepper:document.getElementById('stepNow').textContent})`);
    console.log(width, "UX checks:", JSON.stringify(ux));
    if(!ux.viewport.includes('user-scalable=no')||!ux.viewport.includes('maximum-scale=1')) throw new Error('no-zoom viewport missing');
    if(parseFloat(ux.inputFont)<16) throw new Error('input font <16px: '+ux.inputFont);
    if(!ux.moreHidden) throw new Error('more view should start hidden'); if(ux.tabs.length!==4) throw new Error('need 4 tabs');
    for (const v of ['vault','activity','more','home']) {
      await evaluate(`document.querySelector('[data-view="${v}"]').click()`);
      await sleep(500);
      const st = await evaluate(`({y:window.scrollY,h:document.documentElement.scrollHeight,
        pressed:document.querySelector('[data-view="${v}"]').getAttribute('aria-pressed')})`);
      console.log(width, 'tab', v, JSON.stringify(st));
      if(st.pressed!=='true') throw new Error('tab not active '+v);
      await shot(`tab-${v}-${width}`);
    }
    await evaluate("document.querySelector('[data-view=more]').click()"); await sleep(400);
    await evaluate("document.getElementById('more').scrollIntoView({behavior:'instant'})");
    await sleep(600); await shot(`more-open-${width}`);
    await evaluate("document.querySelectorAll('.reveal').forEach(e=>e.classList.add('in')); document.getElementById('simulate').scrollIntoView({behavior:'instant'}); document.getElementById('simRunBtn').click()");
    await sleep(900); await shot(`simulate-${width}`);
    const simText = await evaluate("document.getElementById('simResult').textContent.slice(0,120).replace(/\\s+/g,' ')");
    console.log(width, "sim result:", simText);
    if (!simText.includes("Would go through")) throw new Error("simulation did not run at " + width);
    for (const sec of ["how", "human", "reports", "console", "v5Panel"]) {
      await evaluate(`document.querySelectorAll('.reveal').forEach(e=>e.classList.add('in')); document.getElementById('${sec}').scrollIntoView({behavior:'instant'})`);
      await sleep(900); await shot(`${sec}-${width}`);
    }
    // light theme + Indonesian
    await evaluate("window.scrollTo(0,0); document.getElementById('themeBtn').click(); document.getElementById('langBtn').click()");
    await sleep(700);
    const langTitle = await evaluate("document.querySelector('#analytics h2').textContent");
    console.log(width, "i18n analytics title:", langTitle);
    await evaluate("window.scrollTo(0,0)");
    await sleep(700); await shot(`id-hero-${width}`);
    console.log(width, "id hero:", await evaluate("document.querySelector('.sub').textContent.slice(0,80)"));
    await evaluate("document.querySelectorAll('.reveal').forEach(e=>e.classList.add('in')); document.getElementById('how').scrollIntoView({behavior:'instant'})");
    await sleep(700); await shot(`id-how-${width}`);
    await evaluate("document.getElementById('console').scrollIntoView({behavior:'instant'})");
    await sleep(700); await shot(`id-console-${width}`);
    console.log(width, "id caps label:", await evaluate("document.querySelector('[data-i18n=capsLabel]').textContent"));
    await evaluate("localStorage.removeItem('leash.theme'); localStorage.removeItem('leash.lang')");
  }
  ws.close();
  console.log("UX SCREENSHOTS OK");
} finally { server.kill(); chrome.kill(); }
