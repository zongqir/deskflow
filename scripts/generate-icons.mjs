/* global Buffer */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  CDPClient,
  findChromeBinary,
  getFreePort,
  sleep,
  waitForHttp,
} from "./verify-ui/harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const ICON_SVG_PATH = path.join(ROOT, "public/icon.svg");

function makeFullBleedSvg(svgText) {
  const out = svgText
    .replace(/(<rect\s+data-bg="outer"[^>]*?)rx="116"/, '$1rx="0"')
    .replace(/<rect\s+data-bg="rim"[^>]*\/>\s*/g, "");
  if (out === svgText || out.includes('rx="116"')) {
    throw new Error("Failed to strip rounded outer rect for full-bleed PNG");
  }
  return out;
}

async function renderSvgToPng(cdp, svgText, size, outPath) {
  const b64 = Buffer.from(svgText, "utf8").toString("base64");
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>*{margin:0;padding:0}html,body{width:${size}px;height:${size}px;overflow:hidden;background:#f4f5f7}img{width:${size}px;height:${size}px;display:block}</style></head><body><img src="data:image/svg+xml;base64,${b64}"></body></html>`;
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: size,
    height: size,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send("Page.navigate", { url: "data:text/html;charset=utf-8," + encodeURIComponent(html) });
  await sleep(160);
  await cdp.screenshot(outPath);
}

async function renderQaSheet(cdp, squircleSvg, fullBleedSvg, outPath) {
  const sqB64 = Buffer.from(squircleSvg, "utf8").toString("base64");
  const fbB64 = Buffer.from(fullBleedSvg, "utf8").toString("base64");
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{width:920px;height:460px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;display:flex;flex-direction:column}
    .row{flex:1;display:flex;align-items:center;justify-content:space-around;padding:24px 36px;gap:20px}
    .light{background:#f5f5f6;color:#111318}
    .dark{background:#111215;color:#e5e7eb}
    .cell{display:flex;flex-direction:column;align-items:center;gap:10px;font-size:12px;font-weight:600}
    .cell span{opacity:0.75}
    .circle{border-radius:50%;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,0.18)}
  </style></head><body>
    <div class="row light">
      <div class="cell"><img src="data:image/svg+xml;base64,${sqB64}" width="144" height="144"><span>144px</span></div>
      <div class="cell"><img src="data:image/svg+xml;base64,${sqB64}" width="64" height="64"><span>64px</span></div>
      <div class="cell"><img src="data:image/svg+xml;base64,${sqB64}" width="32" height="32"><span>32px</span></div>
      <div class="cell"><img src="data:image/svg+xml;base64,${sqB64}" width="16" height="16"><span>16px</span></div>
      <div class="cell"><div class="circle"><img src="data:image/svg+xml;base64,${fbB64}" width="96" height="96" style="display:block"></div><span>Maskable Circle</span></div>
    </div>
    <div class="row dark">
      <div class="cell"><img src="data:image/svg+xml;base64,${sqB64}" width="144" height="144"><span>144px</span></div>
      <div class="cell"><img src="data:image/svg+xml;base64,${sqB64}" width="64" height="64"><span>64px</span></div>
      <div class="cell"><img src="data:image/svg+xml;base64,${sqB64}" width="32" height="32"><span>32px</span></div>
      <div class="cell"><img src="data:image/svg+xml;base64,${sqB64}" width="16" height="16"><span>16px</span></div>
      <div class="cell"><div class="circle"><img src="data:image/svg+xml;base64,${fbB64}" width="96" height="96" style="display:block"></div><span>Maskable Circle</span></div>
    </div>
  </body></html>`;
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 920,
    height: 460,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send("Page.navigate", { url: "data:text/html;charset=utf-8," + encodeURIComponent(html) });
  await sleep(200);
  await cdp.screenshot(outPath);
}

async function main() {
  for (const k of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) {
    delete process.env[k];
  }
  const qaOut = process.argv.includes("--qa") ? "/tmp/df-icon-qa.png" : null;
  const squircleSvg = fs.readFileSync(ICON_SVG_PATH, "utf8");
  const fullBleedSvg = makeFullBleedSvg(squircleSvg);
  const cdpPort = await getFreePort();
  const chromeProfile = fs.mkdtempSync(path.join(os.tmpdir(), "df-icons-"));
  const chromeEnv = { ...process.env };
  delete chromeEnv.DBUS_SESSION_BUS_ADDRESS;
  const chrome = spawn(
    findChromeBinary(),
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--no-proxy-server",
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${chromeProfile}`,
      "--window-size=512,512",
      "about:blank",
    ],
    { env: chromeEnv, stdio: "ignore" }
  );
  let cdp = null;
  try {
    const targetsRes = await waitForHttp(`http://127.0.0.1:${cdpPort}/json/list`);
    const pageTarget = (await targetsRes.json()).find((t) => t.type === "page");
    cdp = new CDPClient(pageTarget.webSocketDebuggerUrl);
    await cdp.send("Page.enable");

    for (const [size, rel] of [
      [512, "public/icon-512.png"],
      [192, "public/icon-192.png"],
      [180, "public/apple-touch-icon.png"],
    ]) {
      const outPath = path.join(ROOT, rel);
      await renderSvgToPng(cdp, fullBleedSvg, size, outPath);
      console.log(`[icons] Generated ${rel} (${size}x${size}, ${Math.round(fs.statSync(outPath).size / 1024)} KB)`);
    }
    if (qaOut) {
      await renderQaSheet(cdp, squircleSvg, fullBleedSvg, qaOut);
      console.log(`[icons] QA sheet written to ${qaOut}`);
    }
  } finally {
    cdp?.close();
    chrome.kill("SIGTERM");
    await sleep(150);
    fs.rmSync(chromeProfile, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("[icons] FAILED:", err);
  process.exit(1);
});
