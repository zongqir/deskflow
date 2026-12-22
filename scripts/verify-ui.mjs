import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  buildMixedFixtureBoard,
  buildStress120Board,
  buildTreeFixtureBoard,
} from "./verify-ui-fixtures.mjs";
import {
  CDPClient,
  ensureDesktopBoard,
  findChromeBinary,
  getFreePort,
  parseArgs,
  seedFixtureBoard,
  sleep,
  startMockLlmServer,
  waitForHttp,
} from "./verify-ui/harness.mjs";
import { runMobileSuite } from "./verify-ui/suite-mobile.mjs";
import { runDesktopTreeSuite } from "./verify-ui/suite-desktop-tree.mjs";
import { runDesktopExecutionSuite } from "./verify-ui/suite-desktop-execution.mjs";
import { runDesktopActionBarSuite } from "./verify-ui/suite-desktop-actionbar.mjs";
import { runCardReaderSuite } from "./verify-ui/suite-card-reader.mjs";
import { runDesktopViewportSuite } from "./verify-ui/suite-desktop-viewport.mjs";
import { runDesktopBilateralSuite } from "./verify-ui/suite-desktop-bilateral.mjs";
import { runDesktopStressSuite } from "./verify-ui/suite-desktop-stress.mjs";
import { runAiPlanSuite } from "./verify-ui/suite-ai-plan.mjs";
import { runDrawerAuthSuite } from "./verify-ui/suite-drawer-auth.mjs";
import { runKbFlowSuite } from "./verify-ui/suite-kb-flow.mjs";
import { runHierarchyPortalsSuite } from "./verify-ui/suite-hierarchy-portals.mjs";
import { runNodeFoldSuite } from "./verify-ui/suite-node-fold.mjs";
import { runI18nSuite } from "./verify-ui/suite-i18n.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const GO_BINARY = path.join(ROOT, "bin/desk-flow");
const DIST_DIR = path.join(ROOT, "dist");

const SUITE_NAMES = [
  "mobile",
  "desktop-tree",
  "desktop-execution",
  "desktop-actionbar",
  "desktop-viewport",
  "desktop-bilateral",
  "desktop-stress",
  "card-reader",
  "ai-plan",
  "drawer-auth",
  "kb-flow",
  "hierarchy-portals",
  "node-fold",
  "i18n",
];

async function main() {
  // Strip proxy variables for local loopback CDP & Go server
  for (const k of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) {
    delete process.env[k];
  }

  const { screenshotsDir, reportPath, only, listSuites } = parseArgs(process.argv.slice(2), ROOT);
  if (listSuites) {
    console.log(SUITE_NAMES.join("\n"));
    return;
  }
  if (only) {
    const unknown = only.filter((n) => !SUITE_NAMES.includes(n));
    if (unknown.length > 0) {
      throw new Error(`Unknown --only suite(s): ${unknown.join(", ")}. Valid: ${SUITE_NAMES.join(", ")}`);
    }
  }
  const selected = only ? SUITE_NAMES.filter((n) => only.includes(n)) : SUITE_NAMES;
  const has = (name) => selected.includes(name);

  assert.ok(fs.existsSync(GO_BINARY), `Missing ${GO_BINARY}; run npm run build first.`);
  assert.ok(fs.existsSync(path.join(DIST_DIR, "index.html")), "Missing dist/index.html; run npm run build first.");

  fs.mkdirSync(screenshotsDir, { recursive: true });

  const chromeBin = findChromeBinary();
  const serverPort = await getFreePort();
  const cdpPort = await getFreePort();
  const baseUrl = `http://127.0.0.1:${serverPort}`;

  const { server: mockLlmServer, port: mockLlmPort } = await startMockLlmServer();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "df-verify-ui-"));
  const dataDir = path.join(tmpDir, "data");
  const chromeProfile = path.join(tmpDir, "chrome");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(chromeProfile, { recursive: true });

  const server = spawn(GO_BINARY, ["serve"], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(serverPort),
      DESKFLOW_DATA_DIR: dataDir,
      DESKFLOW_DIST_DIR: DIST_DIR,
      AUTH_USERS: "",
      AUTH_SECRET: "",
      AUTH_USERS_FILE: "",
      AI_API_BASE: `http://127.0.0.1:${mockLlmPort}/v1`,
      AI_API_KEY: "sk-verify-mock",
      AI_MODEL: "verify-mock-fast",
      AI_DAILY_LIMIT: "20",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverStdout = "";
  let serverStderr = "";
  const appendTail = (prev, chunk) => (prev + chunk.toString()).slice(-4000);
  server.stdout.on("data", (c) => {
    serverStdout = appendTail(serverStdout, c);
  });
  server.stderr.on("data", (c) => {
    serverStderr = appendTail(serverStderr, c);
  });

  let chrome = null;
  let cdp = null;
  const shots = {};

  try {
    await waitForHttp(`${baseUrl}/api/health`);

    // Seed 3 deterministic canonical boards
    const stressBoard = await seedFixtureBoard(baseUrl, buildStress120Board);
    const mixedBoard = await seedFixtureBoard(baseUrl, buildMixedFixtureBoard);
    const treeBoard = await seedFixtureBoard(baseUrl, buildTreeFixtureBoard);

    const chromeEnv = { ...process.env };
    delete chromeEnv.DBUS_SESSION_BUS_ADDRESS;
    chrome = spawn(
      chromeBin,
      [
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--no-proxy-server",
        `--remote-debugging-port=${cdpPort}`,
        `--user-data-dir=${chromeProfile}`,
        "--window-size=390,844",
        "about:blank",
      ],
      { env: chromeEnv, stdio: "ignore" }
    );

    const targetsRes = await waitForHttp(`http://127.0.0.1:${cdpPort}/json/list`);
    const targets = await targetsRes.json();
    const pageTarget = targets.find((t) => t.type === "page");
    assert.ok(pageTarget?.webSocketDebuggerUrl, "CDP page target unavailable");

    cdp = new CDPClient(pageTarget.webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Network.enable");

    const ctx = {
      cdp,
      baseUrl,
      screenshotsDir,
      shots,
      boards: { stressBoard, mixedBoard, treeBoard },
      paths: { ROOT, GO_BINARY, DIST_DIR, tmpDir },
    };

    let desktopMixedReady = false;
    let mobileRes = null;
    let desktopTreeRes = null;
    let cardReaderRes = null;
    let viewportRes = null;
    let bilateralRes = null;
    let stressStandaloneRes = null;
    let aiPlanRes = null;
    let drawerAuthRes = null;
    let kbFlowRes = null;
    let hierarchyPortalsRes = null;
    let nodeFoldRes = null;
    let i18nRes = null;

    if (has("mobile")) {
      mobileRes = await runMobileSuite(ctx);
    }
    if (has("desktop-tree")) {
      desktopTreeRes = await runDesktopTreeSuite(ctx);
      desktopMixedReady = true;
    }
    if (has("desktop-execution")) {
      if (!desktopMixedReady) {
        await ensureDesktopBoard(cdp, baseUrl, mixedBoard.id);
        desktopMixedReady = true;
      }
      await runDesktopExecutionSuite(ctx);
    }
    if (has("desktop-actionbar")) {
      if (!desktopMixedReady) {
        await ensureDesktopBoard(cdp, baseUrl, mixedBoard.id);
        desktopMixedReady = true;
      }
      await runDesktopActionBarSuite(ctx);
    }
    if (has("desktop-viewport")) {
      if (!desktopMixedReady) {
        await ensureDesktopBoard(cdp, baseUrl, mixedBoard.id);
        desktopMixedReady = true;
      }
      viewportRes = await runDesktopViewportSuite(ctx);
    }
    if (has("desktop-bilateral")) {
      if (!desktopMixedReady) {
        await ensureDesktopBoard(cdp, baseUrl, mixedBoard.id);
        desktopMixedReady = true;
      }
      bilateralRes = await runDesktopBilateralSuite(ctx);
    }
    if (has("desktop-stress") && !has("desktop-bilateral")) {
      if (!desktopMixedReady) {
        await ensureDesktopBoard(cdp, baseUrl, mixedBoard.id);
        desktopMixedReady = true;
      }
      stressStandaloneRes = await runDesktopStressSuite({ cdp, screenshotsDir, shots, stressBoard });
    }
    if (has("card-reader")) {
      cardReaderRes = await runCardReaderSuite(ctx);
      desktopMixedReady = false;
    }
    if (has("ai-plan")) {
      if (!desktopMixedReady) {
        await cdp.send("Emulation.setDeviceMetricsOverride", {
          width: 1440,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
      }
      aiPlanRes = await runAiPlanSuite(ctx);
      desktopMixedReady = false;
    }
    if (has("drawer-auth")) {
      drawerAuthRes = await runDrawerAuthSuite(ctx);
    }
    if (has("kb-flow")) {
      kbFlowRes = await runKbFlowSuite(ctx);
    }
    if (has("hierarchy-portals")) {
      hierarchyPortalsRes = await runHierarchyPortalsSuite(ctx);
    }
    if (has("node-fold")) {
      nodeFoldRes = await runNodeFoldSuite(ctx);
    }
    if (has("i18n")) {
      i18nRes = await runI18nSuite(ctx);
    }

    // Global runtime error gate
    assert.equal(cdp.consoleErrors.length, 0, `Console errors: ${cdp.consoleErrors.join("; ")}`);
    assert.equal(cdp.pageErrors.length, 0, `Page errors: ${cdp.pageErrors.join("; ")}`);
    assert.equal(cdp.failedRequests.length, 0, `Failed requests: ${cdp.failedRequests.join("; ")}`);

    const suites = {};
    if (mobileRes) {
      suites.mobileTopology = mobileRes.mobileTopology;
      suites.mobileSelection = mobileRes.mobileSelection;
      suites.mobileKeyboard = mobileRes.mobileKeyboard;
      suites.mobileCanvasP1 = mobileRes.mobileCanvasP1;
      suites.stress120Mobile = mobileRes.stress120Mobile;
    }
    if (desktopTreeRes) {
      suites.desktopTreeAlign = desktopTreeRes.desktopTreeAlign;
      suites.routeADesktop = desktopTreeRes.routeADesktop;
      suites.desktopMixed = desktopTreeRes.desktopMixed;
    }
    if (viewportRes || bilateralRes) {
      suites.desktopBilateral = {
        ...(viewportRes ? { wheelGlide: viewportRes.wheelGlide } : {}),
        ...(bilateralRes
          ? {
              desktopPortCounts: bilateralRes.desktopPortCounts,
              ghostSeen: bilateralRes.ghostSeen,
              desktopArrowNav: bilateralRes.desktopArrowNav,
              ...bilateralRes.bilateralCheck,
            }
          : {}),
      };
    }
    if (bilateralRes) {
      suites.stress120Desktop = bilateralRes.stressDesktop;
    } else if (stressStandaloneRes) {
      suites.stress120Desktop = stressStandaloneRes;
    }
    if (aiPlanRes) {
      suites.desktopAiPlan = aiPlanRes.desktopAiPlan;
    }
    if (aiPlanRes || drawerAuthRes) {
      suites.webAiPhase2 = {
        ...(aiPlanRes
          ? {
              ...aiPlanRes.webAiDesktop,
              subExpandedCount: aiPlanRes.subExpandedCount,
              undoExpandMode: aiPlanRes.undoExpandMode,
            }
          : {}),
        ...(drawerAuthRes ? { mobileAiBox: drawerAuthRes.mobileAiBox } : {}),
      };
    }
    if (drawerAuthRes) {
      suites.drawerAndChrome = drawerAuthRes.drawerAndChrome;
    }
    if (cardReaderRes) {
      suites.cardReader = cardReaderRes.cardReader;
    }
    if (kbFlowRes) {
      suites.kbFlow = kbFlowRes;
    }
    if (hierarchyPortalsRes) {
      suites.hierarchyPortals = hierarchyPortalsRes;
    }
    if (nodeFoldRes) {
      suites.nodeFold = nodeFoldRes;
    }
    if (i18nRes) {
      suites.i18n = i18nRes;
    }

    const report = {
      ok: true,
      chromeBin,
      selectedSuites: selected,
      suites,
      runtimeErrors: { console: 0, page: 0, network: 0 },
      screenshots: shots,
    };

    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } catch (err) {
    if (cdp) {
      if (cdp.consoleErrors.length) console.error("[verify:ui] consoleErrors:", cdp.consoleErrors);
      if (cdp.pageErrors.length) console.error("[verify:ui] pageErrors:", cdp.pageErrors);
      if (cdp.failedRequests.length) console.error("[verify:ui] failedRequests:", cdp.failedRequests);
    }
    if (serverStderr.trim()) console.error("[verify:ui] server stderr tail:\n" + serverStderr);
    if (serverStdout.trim()) console.error("[verify:ui] server stdout tail:\n" + serverStdout);
    throw err;
  } finally {
    cdp?.close();
    chrome?.kill("SIGKILL");
    server.kill("SIGTERM");
    mockLlmServer.closeAllConnections?.();
    mockLlmServer.close();
    await sleep(300);
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

main().catch((err) => {
  console.error("[verify:ui] FAILED:", err);
  process.exit(1);
});
