/* global Buffer, WebSocket */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

export function parseArgs(argv, rootDir) {
  let screenshotsDir = path.join(rootDir, ".tmp/verify-ui");
  let reportPath = null;
  const onlyList = [];
  let listSuites = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--screenshots" && argv[i + 1]) screenshotsDir = path.resolve(argv[++i]);
    else if ((argv[i] === "--json" || argv[i] === "--report") && argv[i + 1]) reportPath = path.resolve(argv[++i]);
    else if (argv[i] === "--only" && argv[i + 1]) {
      for (const name of argv[++i].split(",")) {
        const clean = name.trim().toLowerCase();
        if (clean) onlyList.push(clean);
      }
    } else if (argv[i] === "--list") {
      listSuites = true;
    }
  }
  return {
    screenshotsDir,
    reportPath: reportPath ?? path.join(screenshotsDir, "verify-report.json"),
    only: onlyList.length > 0 ? onlyList : null,
    listSuites,
  };
}

export async function waitForSaved(cdp, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const saving = await cdp.eval(`Boolean(document.querySelector('.df-save-dot.saving'))`);
      if (!saving) return;
    } catch {
      return;
    }
    await sleep(60);
  }
}

export async function ensureDesktopBoard(cdp, baseUrl, boardId) {
  await waitForSaved(cdp);
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send("Page.navigate", { url: `${baseUrl}/?board=${encodeURIComponent(boardId)}` });
  await cdp.waitForSelector('[data-testid="canvas-node"]');
  await sleep(280);
}

export function findChromeBinary() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const cacheRoots = [
    path.join(os.homedir(), ".cache/ms-playwright"),
    path.join(process.env.HOME || "", ".cache/ms-playwright"),
  ];
  const profileBase = path.join("/home", os.userInfo().username, ".antigravity-profiles");
  if (fs.existsSync(profileBase)) {
    for (const p of fs.readdirSync(profileBase)) {
      cacheRoots.push(path.join(profileBase, p, ".cache/ms-playwright"));
    }
  }
  for (const root of cacheRoots) {
    if (!root || !fs.existsSync(root)) continue;
    for (const entry of fs.readdirSync(root)) {
      if (!entry.startsWith("chromium-")) continue;
      for (const rel of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
        const candidate = path.join(root, entry, rel);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  for (const bin of ["chromium", "chromium-browser", "google-chrome"]) {
    try {
      const resolved = execFileSync("which", [bin], { encoding: "utf8" }).trim();
      if (resolved) return resolved;
    } catch {
      // keep looking
    }
  }
  throw new Error("No Chromium/Chrome binary found. Set CHROME_PATH or install Playwright Chromium.");
}

export function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function waitForHttp(url, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {
      // retry
    }
    await sleep(100);
  }
  throw new Error(`Timeout waiting for ${url}`);
}

export class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.loadWaiters = new Set();
    this.consoleErrors = [];
    this.pageErrors = [];
    this.failedRequests = [];
    this.inFlight = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("close", () => {
      for (const [, entry] of this.pending) {
        globalThis.clearTimeout(entry.timer);
        entry.reject(new Error(`CDP WebSocket closed (pending ${entry.method})`));
      }
      this.pending.clear();
      for (const fn of this.loadWaiters) fn();
      this.loadWaiters.clear();
    });
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject, callerStack, method, timer } = this.pending.get(msg.id);
        globalThis.clearTimeout(timer);
        this.pending.delete(msg.id);
        if (msg.error) {
          const err = new Error(`${msg.error.message} (CDP ${method})`);
          if (callerStack) err.stack = `${err.message}\n${callerStack}`;
          reject(err);
        } else {
          resolve(msg.result);
        }
        return;
      }
      if (msg.method === "Page.loadEventFired") {
        for (const fn of this.loadWaiters) fn();
        this.loadWaiters.clear();
        return;
      }
      if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
        this.consoleErrors.push(
          (msg.params.args || []).map((a) => a.value ?? a.description ?? "").join(" ")
        );
      } else if (msg.method === "Runtime.exceptionThrown") {
        this.pageErrors.push(
          msg.params?.exceptionDetails?.exception?.description ||
            msg.params?.exceptionDetails?.text ||
            "Uncaught exception"
        );
      } else if (msg.method === "Network.requestWillBeSent") {
        const rid = msg.params?.requestId;
        if (rid) this.inFlight.set(rid, `${msg.params.request?.method || "GET"} ${msg.params.request?.url || ""}`);
      } else if (msg.method === "Network.loadingFinished" || msg.method === "Network.loadingFailed") {
        const rid = msg.params?.requestId;
        if (rid) this.inFlight.delete(rid);
      } else if (msg.method === "Network.responseReceived") {
        const status = msg.params?.response?.status ?? 200;
        const url = msg.params?.response?.url ?? "";
        if (status >= 400 && !url.includes("favicon")) {
          this.failedRequests.push(`${status} ${url}`);
        }
      }
    });
  }
  _sendRaw(method, params = {}, timeoutMs = 20000) {
    const id = ++this.id;
    const callerStack = new Error().stack?.split("\n").slice(2).join("\n");
    return new Promise((resolve, reject) => {
      const timer = globalThis.setTimeout(() => {
        if (this.pending.delete(id)) {
          const err = new Error(`CDP timeout after ${timeoutMs}ms (${method})`);
          if (callerStack) err.stack = `${err.message}\n${callerStack}`;
          reject(err);
        }
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, callerStack, method, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async send(method, params = {}) {
    await this.ready;
    if (method === "Page.navigate" || method === "Page.reload") {
      let settled = false;
      let finish = () => {
        settled = true;
      };
      const loaded = new Promise((resolve) => {
        finish = () => {
          if (settled) return;
          settled = true;
          this.loadWaiters.delete(finish);
          resolve();
        };
        this.loadWaiters.add(finish);
      });
      const res = await this._sendRaw(method, params);
      if (res?.errorText || settled) {
        finish();
        return res;
      }
      const timer = globalThis.setTimeout(finish, 10000);
      await loaded;
      globalThis.clearTimeout(timer);
      return res;
    }
    return this._sendRaw(method, params);
  }
  async eval(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          "Eval exception"
      );
    }
    return res.result?.value;
  }
  async waitForSelector(selector, timeoutMs = 6000) {
    const start = Date.now();
    const expr = `Boolean(document.querySelector(${JSON.stringify(selector)}))`;
    while (Date.now() - start < timeoutMs) {
      try {
        const res = await this.send("Runtime.evaluate", {
          expression: expr,
          awaitPromise: false,
          returnByValue: true,
        });
        if (!res.exceptionDetails && res.result?.value) return;
      } catch (err) {
        const msg = String(err?.message || err);
        if (
          !msg.includes("Execution context was destroyed") &&
          !msg.includes("Cannot find context") &&
          !msg.includes("Promise was collected")
        ) {
          throw err;
        }
      }
      await sleep(80);
    }
    let diag = "";
    try {
      const snap = await this.send("Runtime.evaluate", {
        expression: `JSON.stringify({ href: location.href, text: (document.body?.innerText || "").replace(/\\s+/g, " ").slice(0, 160), rootHtmlLen: document.getElementById("root")?.innerHTML?.length ?? -1 })`,
        awaitPromise: false,
        returnByValue: true,
      });
      diag = ` | dom=${snap.result?.value || "?"} inFlight=${JSON.stringify(Array.from(this.inFlight.values()).slice(-6))} console=${JSON.stringify(this.consoleErrors.slice(-3))} page=${JSON.stringify(this.pageErrors.slice(-3))} net=${JSON.stringify(this.failedRequests.slice(-3))}`;
    } catch {
      // ignore diag failure
    }
    throw new Error(`Timed out waiting for selector: ${selector}${diag}`);
  }
  async screenshot(fullPath) {
    const { data } = await this.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(fullPath, Buffer.from(data, "base64"));
    return fullPath;
  }
  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

export async function seedFixtureBoard(baseUrl, builder) {
  const placeholder = builder("tmp");
  const createRes = await fetch(`${baseUrl}/api/boards`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: placeholder.name }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  const realId = created.board?.id ?? created.id;
  const fullBoard = builder(realId);
  const putRes = await fetch(`${baseUrl}/api/boards/${realId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(fullBoard),
  });
  assert.equal(putRes.status, 200);
  return { id: realId, name: fullBoard.name };
}

export async function openBoardInDrawer(cdp, boardName) {
  await cdp.eval(`(() => {
    const btn = document.querySelector('[data-testid="mobile-drawer-btn"]') || document.querySelector('.df-top-left .df-icon-btn');
    btn?.click();
  })()`);
  const deadline = Date.now() + 4000;
  let clicked = false;
  while (Date.now() < deadline) {
    clicked = await cdp.eval(`(() => {
      const rows = Array.from(document.querySelectorAll('.df-board-row'));
      const target = rows.find(r => r.textContent && r.textContent.includes(${JSON.stringify(boardName)})) || null;
      if (!target) return false;
      target.click();
      return true;
    })()`);
    if (clicked) break;
    await sleep(40);
  }
  if (!clicked) throw new Error(`Board not found in drawer: ${boardName}`);
  await sleep(450);
}

/** Local deterministic OpenAI-compatible stub for Phase 2 Web UI AI verification (zero external network calls). */
export async function startMockLlmServer() {
  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/v1/chat/completions") {
      let body = "";
      req.on("data", (c) => {
        body += c;
      });
      req.on("end", () => {
        const isPatch =
          body.includes("增量融入当前") || body.includes("Merge the following new information");
        const isExpand =
          !isPatch &&
          (body.includes("拆解以下卡片") ||
            body.includes("下一层执行子画布") ||
            body.includes("Break down the following card"));
        const content = isPatch
          ? JSON.stringify({
              summary: "补充交通卡与咖啡点",
              addNodes: [
                { id: "p1", md: "### 购买关西周游券\n提前绑定交通卡", orb: "active", afterNodeId: "k1" },
              ],
              updateNodes: [{ id: "k2", appendMd: "- [ ] 顺路去鸭川咖啡店" }],
              addEdges: [{ from: "k1", to: "p1", label: "准备" }],
            })
          : isExpand
            ? JSON.stringify({
                name: "子画布拆解",
                nodes: [
                  { id: "sub1", md: "### 确认早班新干线\n- [ ] 锁定 07:30 班次", orb: "core" },
                  { id: "sub2", md: "### 核对伏见稻荷避人流路线\n早 8 点前入山", orb: "waiting" },
                  { id: "sub3", md: "是否顺路去宇治？", orb: "fuzzy", shape: "decision" },
                ],
                edges: [
                  { from: "sub1", to: "sub2", label: "抵达" },
                  { from: "sub2", to: "sub3", label: "午后" },
                ],
              })
            : JSON.stringify({
                name: "周末京都两日规划",
                stages: [
                  { id: "st-day1", title: "Day 1 · 东山线", tint: "sky", nodes: ["k1", "k2"] },
                  { id: "st-day2", title: "Day 2 · 岚山线", tint: "mint", nodes: ["k3", "k4"] },
                ],
                nodes: [
                  { id: "k1", md: "### 伏见稻荷晨拍\n- [ ] 07:30 出发\n- [ ] 穿好走鞋", orb: "core", shape: "pill" },
                  { id: "k2", md: "### 清水寺至祇园漫步\n避开主街拥堵段", orb: "active" },
                  { id: "k3", md: "### 岚山竹林与渡月桥\n提前订小火车票", orb: "core" },
                  { id: "k4", md: "返程伴手礼采购\n预留 40 分钟", orb: "recede" },
                ],
                edges: [
                  { from: "k1", to: "k2", label: "午后" },
                  { from: "k2", to: "k3", label: "次日" },
                  { from: "k3", to: "k4", label: "傍晚" },
                ],
              });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content } }] }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const port = await new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve(typeof addr === "object" && addr ? addr.port : 0);
    });
  });

  return { server, port };
}

export async function waitUntilSaved(cdp, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  await sleep(320);
  while (Date.now() < deadline) {
    const saving = await cdp.eval(`Boolean(document.querySelector('.df-save-dot.saving'))`);
    if (!saving) break;
    await sleep(80);
  }
  await sleep(220);
}
