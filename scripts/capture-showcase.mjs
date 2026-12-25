/* global Buffer */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  CDPClient,
  findChromeBinary,
  getFreePort,
  sleep,
  waitForHttp,
} from "./verify-ui/harness.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const ASSETS_DIR = path.join(ROOT, "docs/assets");
const GO_BINARY = path.join(ROOT, "bin/desk-flow");
const DIST_DIR = path.join(ROOT, "dist");

async function loadShowcaseBoards(tmpDir) {
  const outFile = path.join(tmpDir, "showcase.mjs");
  execFileSync(
    path.join(ROOT, "node_modules/.bin/esbuild"),
    [
      path.join(ROOT, "shared/demoShowcaseBoards.ts"),
      "--bundle",
      "--platform=node",
      "--format=esm",
      `--outfile=${outFile}`,
    ],
    { cwd: ROOT, stdio: "inherit" }
  );
  const mod = await import(pathToFileURL(outFile).href);
  return mod.createDemoShowcaseBoards;
}

async function seedBoard(baseUrl, boardObj) {
  const createRes = await fetch(`${baseUrl}/api/boards`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: boardObj.name }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  const realId = created.board?.id ?? created.id;
  const payload = { ...boardObj, id: realId };
  const putRes = await fetch(`${baseUrl}/api/boards/${realId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  assert.equal(putRes.status, 200);
  return realId;
}

async function checkCanvasOverlaps(cdp, label) {
  const res = await cdp.eval(`(() => {
    const nodes = Array.from(document.querySelectorAll('[data-testid="canvas-node"]')).map((el) => {
      const r = el.getBoundingClientRect();
      return { id: el.getAttribute('data-node-id'), l: r.left, r: r.right, t: r.top, b: r.bottom };
    });
    const overlaps = [];
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j];
        if (a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t) {
          overlaps.push([a.id, b.id]);
        }
      }
    }
    return { count: nodes.length, overlaps };
  })()`);
  assert.equal(res.overlaps.length, 0, `${label} has card overlaps: ${JSON.stringify(res.overlaps)}`);
  console.log(`[showcase] ${label}: ${res.count} cards, 0 overlaps`);
}

async function setThemeAndLocale(cdp, baseUrl, theme, locale) {
  await cdp.send("Page.navigate", { url: `${baseUrl}/?lang=${locale}` });
  await sleep(160);
  await cdp.eval(`(() => {
    localStorage.setItem("deskflow-theme", ${JSON.stringify(theme)});
    localStorage.setItem("deskflow-locale", ${JSON.stringify(locale)});
  })()`);
}

async function typeText(cdp, text) {
  await cdp.send("Input.insertText", { text });
}

async function pressKey(cdp, key, code, vk, modifiers = 0) {
  await cdp.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key,
    code,
    windowsVirtualKeyCode: vk,
    modifiers,
  });
  await cdp.send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key,
    code,
    windowsVirtualKeyCode: vk,
    modifiers,
  });
}

async function clickEl(cdp, selector) {
  const pt = await cdp.eval(`(() => {
    const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();
    return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
  })()`);
  assert.ok(pt, `Selector not found: ${selector}`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
}

async function recordWorkflowGif(cdp, baseUrl, tmpDir, outGif) {
  const framesDir = path.join(tmpDir, "gif-frames");
  fs.mkdirSync(framesDir, { recursive: true });
  let frameIdx = 0;
  const grab = async (repeat = 1) => {
    const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
    const buf = Buffer.from(data, "base64");
    for (let i = 0; i < repeat; i++) {
      fs.writeFileSync(path.join(framesDir, `f-${String(frameIdx++).padStart(4, "0")}.png`), buf);
    }
  };

  // Fresh blank board in English light mode
  const res = await fetch(`${baseUrl}/api/boards`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Release Sketch" }),
  });
  const created = await res.json();
  const boardId = created.board?.id ?? created.id;

  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 960,
    height: 600,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await setThemeAndLocale(cdp, baseUrl, "day", "en");
  await cdp.send("Page.navigate", { url: `${baseUrl}/?board=${encodeURIComponent(boardId)}&lang=en` });
  await cdp.waitForSelector(".df-stage", 6000);
  await sleep(600);
  await grab(3);

  // Double-click left-of-center on empty stage to create root card
  const stagePt = await cdp.eval(`(() => {
    const r = document.querySelector('.df-stage')?.getBoundingClientRect();
    return r ? { x: Math.round(r.left + 250), y: Math.round(r.top + r.height * 0.46) } : { x: 250, y: 275 };
  })()`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: stagePt.x, y: stagePt.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: stagePt.x, y: stagePt.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: stagePt.x, y: stagePt.y, button: "left", clickCount: 2 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: stagePt.x, y: stagePt.y, button: "left", clickCount: 2 });
  await cdp.waitForSelector('[data-testid="canvas-node"].editing [contenteditable="true"]', 5000);
  await sleep(140);
  await typeText(cdp, "Ship v1.0");
  await sleep(180);
  await grab(3);

  // Commit with Enter -> Tab to branch right
  await pressKey(cdp, "Enter", "Enter", 13);
  await sleep(220);
  await grab(2);
  await pressKey(cdp, "Tab", "Tab", 9);
  await cdp.waitForSelector('[data-testid="canvas-node"].editing [contenteditable="true"]', 5000);
  await sleep(140);
  await typeText(cdp, "Docker GHCR");
  await sleep(180);
  await grab(3);

  // Commit with Enter -> Enter for sibling
  await pressKey(cdp, "Enter", "Enter", 13);
  await sleep(220);
  await grab(2);
  await pressKey(cdp, "Enter", "Enter", 13);
  await cdp.waitForSelector('[data-testid="canvas-node"].editing [contenteditable="true"]', 5000);
  await sleep(140);
  await typeText(cdp, "Smoke Test");
  await sleep(180);
  await grab(3);

  // Commit sibling -> stamp Blocked, select branch -> stamp Fuzzy, select root -> stamp Core + Active
  await pressKey(cdp, "Enter", "Enter", 13);
  await sleep(220);
  await clickEl(cdp, '[data-testid="dock-orb-waiting"]');
  await sleep(260);
  await grab(3);

  // Second branch -> Fuzzy
  const nodeBoxes = await cdp.eval(`Array.from(document.querySelectorAll('[data-testid="canvas-node"]')).map((el) => {
    const r = el.getBoundingClientRect();
    return { id: el.getAttribute('data-node-id'), text: (el.innerText || '').trim(), x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2) };
  })`);
  const ghcr = nodeBoxes.find((n) => n.text.includes("Docker"));
  const root = nodeBoxes.find((n) => n.text.includes("Ship v1.0"));
  assert.ok(ghcr && root, `Missing gif nodes: ${JSON.stringify(nodeBoxes)}`);

  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: ghcr.x, y: ghcr.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: ghcr.x, y: ghcr.y, button: "left", clickCount: 1 });
  await sleep(140);
  await clickEl(cdp, '[data-testid="dock-orb-fuzzy"]');
  await sleep(260);
  await grab(3);

  // Root -> Core + Active -> Causal Spotlight (Ctrl+.)
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: root.x, y: root.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: root.x, y: root.y, button: "left", clickCount: 1 });
  await sleep(140);
  await clickEl(cdp, '[data-testid="dock-orb-core"]');
  await sleep(200);
  await clickEl(cdp, '[data-testid="dock-orb-active"]');
  await sleep(260);
  await grab(4);

  // Toggle causal spotlight
  await pressKey(cdp, ".", "Period", 190, 2); // Ctrl+.
  await sleep(320);
  await grab(5);

  // Also grab 1 frame clearing spotlight
  await pressKey(cdp, "Escape", "Escape", 27);
  await sleep(220);
  await grab(4);

  const palettePath = path.join(tmpDir, "palette.png");
  const inputPattern = path.join(framesDir, "f-%04d.png");
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-framerate", "4",
      "-i", inputPattern,
      "-vf", "fps=4,scale=960:-1:flags=lanczos,palettegen=max_colors=64:stats_mode=diff",
      palettePath,
    ],
    { stdio: "ignore" }
  );
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-framerate", "4",
      "-i", inputPattern,
      "-i", palettePath,
      "-lavfi", "fps=4,scale=960:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=3",
      "-loop", "0",
      outGif,
    ],
    { stdio: "ignore" }
  );
  const sizeKb = Math.round(fs.statSync(outGif).size / 1024);
  console.log(`[showcase] demo-workflow.gif: ${frameIdx} frames, ${sizeKb} KB`);
}

async function renderSocialPreview(cdp, previewPngPath, outPath) {
  const imgB64 = fs.readFileSync(previewPngPath).toString("base64");
  const iconB64 = fs.readFileSync(path.join(ROOT, "public/icon.svg")).toString("base64");
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 1280px; height: 640px;
    background: radial-gradient(circle at 18% 15%, #eef4ff 0%, #f6f7f9 48%, #edeff3 100%);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif;
    display: flex; align-items: center; justify-content: space-between;
    padding: 56px 56px 56px 64px; gap: 38px; overflow: hidden; color: #111827;
  }
  .left { flex: 0 0 440px; display: flex; flex-direction: column; gap: 18px; }
  .badge {
    display: inline-flex; align-items: center; gap: 8px; align-self: flex-start;
    padding: 6px 14px; border-radius: 999px; font-size: 14px; font-weight: 600;
    background: #ffffff; border: 1px solid rgba(15,23,42,0.1); color: #0284c7;
    box-shadow: 0 2px 8px rgba(15,23,42,0.05);
  }
  .dot { width: 8px; height: 8px; border-radius: 999px; background: #0ea5e9; }
  h1 { font-size: 60px; line-height: 1.03; letter-spacing: -0.04em; font-weight: 800; color: #0f172a; }
  .brand-row { display: flex; align-items: center; gap: 16px; }
  .brand-icon { width: 60px; height: 60px; border-radius: 14px; box-shadow: 0 6px 18px rgba(15,23,42,0.12), 0 1px 3px rgba(15,23,42,0.08); flex-shrink: 0; }
  p { font-size: 22px; line-height: 1.42; color: #475569; font-weight: 450; }
  .orbs { display: flex; gap: 12px; align-items: center; margin-top: 6px; }
  .orb {
    display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600;
    color: #334155; background: rgba(255,255,255,0.85); padding: 6px 12px; border-radius: 999px;
    border: 1px solid rgba(15,23,42,0.08);
  }
  .orb i { width: 10px; height: 10px; border-radius: 999px; display: inline-block; }
  .meta { font-size: 14px; color: #64748b; margin-top: 8px; font-weight: 500; }
  .right {
    flex: 1; height: auto; border-radius: 16px; overflow: hidden;
    background: #fff; border: 1px solid rgba(15,23,42,0.1);
    box-shadow: 0 24px 60px rgba(15,23,42,0.14), 0 4px 14px rgba(15,23,42,0.06);
  }
  .right img { width: 100%; height: auto; display: block; }
</style>
</head>
<body>
  <div class="left">
    <div class="badge"><span class="dot"></span>Source-Available · MITNC-1.0</div>
    <div class="brand-row">
      <img class="brand-icon" src="data:image/svg+xml;base64,${iconB64}" alt="DeskFlow" />
      <h1>DeskFlow</h1>
    </div>
    <p>Mind-map keyboard flow meets freeform whiteboard — zero forms, optical status orbs, and single-binary Go self-hosting.</p>
    <div class="orbs">
      <span class="orb"><i style="background:#0f172a"></i>Core</span>
      <span class="orb"><i style="background:#0284c7"></i>Active</span>
      <span class="orb"><i style="background:#f59e0b"></i>Fuzzy</span>
      <span class="orb"><i style="background:#ef4444"></i>Blocked</span>
    </div>
    <div class="meta">github.com/zongqir/deskflow &nbsp;·&nbsp; deskflow.zongqir.com</div>
  </div>
  <div class="right"><img src="data:image/png;base64,${imgB64}" /></div>
</body>
</html>`;
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 640,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send("Page.navigate", { url: "data:text/html;charset=utf-8," + encodeURIComponent(html) });
  await sleep(300);
  await cdp.screenshot(outPath);
  console.log(`[showcase] social-preview.png written`);
}

async function launchChrome(cdpPort, chromeProfile, windowSize) {
  const chromeEnv = { ...process.env };
  delete chromeEnv.DBUS_SESSION_BUS_ADDRESS;
  const chrome = spawn(
    findChromeBinary(),
    ["--headless=new", "--no-sandbox", "--disable-gpu", "--no-proxy-server", `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${chromeProfile}`, `--window-size=${windowSize}`, "about:blank"],
    { env: chromeEnv, stdio: "ignore" }
  );
  const targetsRes = await waitForHttp(`http://127.0.0.1:${cdpPort}/json/list`);
  const pageTarget = (await targetsRes.json()).find((t) => t.type === "page");
  const cdp = new CDPClient(pageTarget.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Network.enable");
  return { chrome, cdp };
}

async function main() {
  for (const k of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) {
    delete process.env[k];
  }
  if (process.argv.includes("--social-only")) {
    const previewPath = path.join(ASSETS_DIR, "preview.png");
    assert.ok(fs.existsSync(previewPath), "Missing docs/assets/preview.png; run full capture-showcase first.");
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "df-social-"));
    const chromeProfile = path.join(tmpDir, "chrome");
    fs.mkdirSync(chromeProfile, { recursive: true });
    let chrome = null;
    let cdp = null;
    try {
      ({ chrome, cdp } = await launchChrome(await getFreePort(), chromeProfile, "1280,640"));
      await renderSocialPreview(cdp, previewPath, path.join(ASSETS_DIR, "social-preview.png"));
      assert.deepEqual(cdp.consoleErrors, [], `Console errors during social preview capture: ${JSON.stringify(cdp.consoleErrors)}`);
      assert.deepEqual(cdp.pageErrors, [], `Page errors during social preview capture: ${JSON.stringify(cdp.pageErrors)}`);
    } finally {
      cdp?.close();
      chrome?.kill("SIGTERM");
      await sleep(250);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    return;
  }
  assert.ok(fs.existsSync(GO_BINARY), "Missing bin/desk-flow; run npm run build:ui first.");
  assert.ok(fs.existsSync(path.join(DIST_DIR, "index.html")), "Missing dist/index.html; run npm run build:ui first.");
  fs.mkdirSync(ASSETS_DIR, { recursive: true });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "df-showcase-"));
  const dataDir = path.join(tmpDir, "data");
  const chromeProfile = path.join(tmpDir, "chrome");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(chromeProfile, { recursive: true });

  const port = await getFreePort();
  const cdpPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const server = spawn(GO_BINARY, ["serve"], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      DESKFLOW_DATA_DIR: dataDir,
      DESKFLOW_DIST_DIR: DIST_DIR,
      AUTH_USERS: "",
      AUTH_SECRET: "",
    },
    stdio: "ignore",
  });

  let chrome = null;
  let cdp = null;
  try {
    await waitForHttp(`${baseUrl}/api/health`);
    const createDemoShowcaseBoards = await loadShowcaseBoards(tmpDir);
    const [enLaunch, enAgent] = createDemoShowcaseBoards(new Date(), "en");
    const [zhLaunch] = createDemoShowcaseBoards(new Date(), "zh-CN");
    const enLaunchId = await seedBoard(baseUrl, enLaunch);
    const enAgentId = await seedBoard(baseUrl, enAgent);
    const zhLaunchId = await seedBoard(baseUrl, zhLaunch);

    ({ chrome, cdp } = await launchChrome(cdpPort, chromeProfile, "1440,900"));

    // 1. preview.png (Light, EN, Product Launch)
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await setThemeAndLocale(cdp, baseUrl, "day", "en");
    await cdp.send("Page.navigate", { url: `${baseUrl}/?board=${encodeURIComponent(enLaunchId)}&lang=en` });
    await cdp.waitForSelector('[data-testid="canvas-node"]', 6000);
    await sleep(420);
    await checkCanvasOverlaps(cdp, "preview.png (en launch)");
    await cdp.screenshot(path.join(ASSETS_DIR, "preview.png"));

    // 2. preview-dark.png (Dark, EN, AI Agent)
    await setThemeAndLocale(cdp, baseUrl, "night", "en");
    await cdp.send("Page.navigate", { url: `${baseUrl}/?board=${encodeURIComponent(enAgentId)}&lang=en` });
    await cdp.waitForSelector('[data-testid="canvas-node"]', 6000);
    await sleep(420);
    await checkCanvasOverlaps(cdp, "preview-dark.png (en agent)");
    await cdp.screenshot(path.join(ASSETS_DIR, "preview-dark.png"));

    // 3. preview.zh-CN.png (Light, zh-CN, Launch)
    await setThemeAndLocale(cdp, baseUrl, "day", "zh-CN");
    await cdp.send("Page.navigate", { url: `${baseUrl}/?board=${encodeURIComponent(zhLaunchId)}&lang=zh-CN` });
    await cdp.waitForSelector('[data-testid="canvas-node"]', 6000);
    await sleep(420);
    await checkCanvasOverlaps(cdp, "preview.zh-CN.png (zh launch)");
    await cdp.screenshot(path.join(ASSETS_DIR, "preview.zh-CN.png"));

    // 4. preview-mobile.png (Outline + Touch Canvas side-by-side)
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await setThemeAndLocale(cdp, baseUrl, "day", "en");
    await cdp.send("Page.navigate", { url: `${baseUrl}/?board=${encodeURIComponent(enLaunchId)}&lang=en` });
    await cdp.waitForSelector('[data-testid="mobile-list-view"]', 6000);
    await sleep(360);
    const mList = path.join(tmpDir, "mobile-list.png");
    await cdp.screenshot(mList);

    await clickEl(cdp, '[data-testid="mobile-view-canvas"]');
    await cdp.waitForSelector('[data-testid="canvas-node"]', 6000);
    await sleep(360);
    const mCanvas = path.join(tmpDir, "mobile-canvas.png");
    await cdp.screenshot(mCanvas);

    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-i", mList,
        "-i", mCanvas,
        "-filter_complex",
        "[0:v]scale=390:844,pad=430:904:20:30:#e9edf2[l];[1:v]scale=390:844,pad=430:904:20:30:#e9edf2[r];[l][r]hstack=inputs=2",
        path.join(ASSETS_DIR, "preview-mobile.png"),
      ],
      { stdio: "ignore" }
    );
    console.log("[showcase] preview-mobile.png written");

    // 5. demo-workflow.gif (live workflow recording)
    await recordWorkflowGif(cdp, baseUrl, tmpDir, path.join(ASSETS_DIR, "demo-workflow.gif"));

    // 6. social-preview.png (1280x640 OG image)
    await renderSocialPreview(cdp, path.join(ASSETS_DIR, "preview.png"), path.join(ASSETS_DIR, "social-preview.png"));

    assert.deepEqual(cdp.consoleErrors, [], `Console errors during showcase capture: ${JSON.stringify(cdp.consoleErrors)}`);
    assert.deepEqual(cdp.pageErrors, [], `Page errors during showcase capture: ${JSON.stringify(cdp.pageErrors)}`);
    console.log("[showcase] All assets generated cleanly.");
  } finally {
    cdp?.close();
    chrome?.kill("SIGTERM");
    server.kill("SIGTERM");
    await sleep(250);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("[showcase] FAILED:", err);
  process.exit(1);
});
