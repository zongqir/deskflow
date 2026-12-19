import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import type { CliConfig } from "./client.js";

const LOCK_UID = typeof process.getuid === "function" ? process.getuid() : "u";
const LOCK_PATH = path.join(os.tmpdir(), `deskflow-snapshot-${LOCK_UID}.lock`);

function safeHomeDir(): string {
  try {
    return os.homedir() || process.env.HOME || os.tmpdir();
  } catch {
    return process.env.HOME || os.tmpdir();
  }
}

export function isSameOriginApiUrl(inputUrl: string, baseHref: string, origin: string): boolean {
  try {
    const parsed = new URL(inputUrl, baseHref);
    return parsed.origin === origin && parsed.pathname.startsWith("/api/");
  } catch {
    return false;
  }
}

function getFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Failed to allocate ephemeral debug port")));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

function findChromeBinary(): string {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const cacheRoots = [
    path.join(safeHomeDir(), ".cache/ms-playwright"),
    path.join(process.env.HOME || "", ".cache/ms-playwright"),
  ];
  try {
    const profileBase = path.join("/home", os.userInfo().username, ".antigravity-profiles");
    if (fs.existsSync(profileBase)) {
      for (const p of fs.readdirSync(profileBase)) {
        cacheRoots.push(path.join(profileBase, p, ".cache/ms-playwright"));
      }
    }
  } catch {
    // ignore if passwd lookup unavailable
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
      // continue
    }
  }
  throw new Error("No Chromium binary found; set CHROME_PATH or install Playwright Chromium.");
}

function acquireSnapshotLock(timeoutMs = 15_000): () => void {
  const start = Date.now();
  while (true) {
    try {
      const fd = fs.openSync(LOCK_PATH, "wx", 0o600);
      fs.writeFileSync(fd, `${process.pid}\n`);
      fs.closeSync(fd);
      return () => {
        try {
          fs.unlinkSync(LOCK_PATH);
        } catch {
          // ignore
        }
      };
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== "EEXIST") throw err;
      // Clear stale lock immediately if owner PID is dead or lock is > 60s old
      try {
        const rawPid = Number.parseInt(fs.readFileSync(LOCK_PATH, "utf8").trim(), 10);
        let ownerAlive = false;
        if (Number.isFinite(rawPid) && rawPid > 0) {
          try {
            process.kill(rawPid, 0);
            ownerAlive = true;
          } catch {
            ownerAlive = false;
          }
        }
        const st = fs.statSync(LOCK_PATH);
        if (!ownerAlive || Date.now() - st.mtimeMs > 60_000) {
          fs.unlinkSync(LOCK_PATH);
          continue;
        }
      } catch {
        if (Date.now() - start > timeoutMs) {
          throw new Error(`Timed out waiting for snapshot lock (${LOCK_PATH})`, { cause: err });
        }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
        continue;
      }
      if (Date.now() - start > timeoutMs) {
        throw new Error(`Timed out waiting for snapshot lock (${LOCK_PATH})`, {
          cause: err,
        });
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
    }
  }
}

function fetchDebuggerWsUrl(
  port: number,
  timeoutMs = 8000,
  isChildDead?: () => boolean
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      if (isChildDead?.()) {
        reject(new Error("Chromium exited before CDP target became ready"));
        return;
      }
      const req = http.get(`http://127.0.0.1:${port}/json/list`, (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => {
          try {
            const list = JSON.parse(body) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
            const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
            if (page?.webSocketDebuggerUrl) {
              resolve(page.webSocketDebuggerUrl);
              return;
            }
          } catch {
            // retry
          }
          if (Date.now() > deadline) reject(new Error("CDP target not ready"));
          else setTimeout(attempt, 120);
        });
      });
      req.on("error", () => {
        if (Date.now() > deadline) reject(new Error("CDP connection failed"));
        else setTimeout(attempt, 120);
      });
    };
    attempt();
  });
}

class CdpSession {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data)) as {
        id?: number;
        result?: unknown;
        error?: { message?: string };
      };
      if (msg.id && this.pending.has(msg.id)) {
        const h = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) h.reject(new Error(msg.error.message || "CDP error"));
        else h.resolve(msg.result);
      }
    });
    ws.addEventListener("close", () => {
      for (const [, h] of this.pending) {
        h.reject(new Error("CDP WebSocket closed unexpectedly"));
      }
      this.pending.clear();
    });
  }

  static connect(wsUrl: string, timeoutMs = 8000): Promise<CdpSession> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(new Error(`CDP WebSocket connect timeout (${timeoutMs}ms)`));
      }, timeoutMs);
      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve(new CdpSession(ws));
      });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("CDP WebSocket open error"));
      });
    });
  }

  send(method: string, params: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) {
          reject(new Error(`CDP command timeout (${timeoutMs}ms): ${method}`));
        }
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    this.ws.close();
  }
}

export interface SnapshotOptions {
  boardId: string;
  outPath: string;
  viewport: "desktop" | "mobile";
  timeoutMs?: number;
}

/** Capture a real rendered PNG screenshot via single-concurrency headless Chromium CDP. */
export async function captureBoardSnapshot(
  cfg: CliConfig,
  opts: SnapshotOptions
): Promise<{ outPath: string; width: number; height: number }> {
  const releaseLock = acquireSnapshotLock();
  const chromeBin = findChromeBinary();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "df-snap-"));
  const debugPort = await getFreeLoopbackPort();
  const width = opts.viewport === "mobile" ? 390 : 1440;
  const height = opts.viewport === "mobile" ? 844 : 900;
  const timeoutMs = opts.timeoutMs ?? 15_000;

  const chromeEnv = { ...process.env };
  delete chromeEnv.HTTP_PROXY;
  delete chromeEnv.HTTPS_PROXY;
  delete chromeEnv.ALL_PROXY;
  delete chromeEnv.http_proxy;
  delete chromeEnv.https_proxy;
  delete chromeEnv.all_proxy;

  const chrome = spawn(
    chromeBin,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--no-proxy-server",
      "--disable-dev-shm-usage",
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${userDataDir}`,
      `--window-size=${width},${height}`,
      "about:blank",
    ],
    { env: chromeEnv, stdio: "ignore" }
  );

  let childDead = false;
  chrome.once("exit", () => {
    childDead = true;
  });
  chrome.once("error", () => {
    childDead = true;
  });

  let cdp: CdpSession | null = null;
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearTimeout(killTimer);
    try {
      cdp?.close();
    } catch {
      // ignore
    }
    try {
      chrome.kill("SIGKILL");
    } catch {
      // ignore
    }
    fs.rmSync(userDataDir, { recursive: true, force: true });
    releaseLock();
  };
  const onSignal = () => {
    cleanup();
    process.exit(130);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  const killTimer = setTimeout(() => {
    try {
      chrome.kill("SIGKILL");
    } catch {
      // ignore
    }
  }, timeoutMs + 8000);

  try {
    const wsUrl = await fetchDebuggerWsUrl(debugPort, Math.min(8000, timeoutMs), () => childDead);
    cdp = await CdpSession.connect(wsUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    if (cfg.token) {
      // Inject Bearer strictly on same-origin /api/* fetch calls via URL origin parsing
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `(() => {
          const origFetch = window.fetch.bind(window);
          const tok = ${JSON.stringify(cfg.token)};
          window.fetch = (input, init) => {
            const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
            let sameOriginApi = false;
            try {
              const parsed = new URL(url, location.href);
              sameOriginApi = parsed.origin === location.origin && parsed.pathname.startsWith("/api/");
            } catch {
              sameOriginApi = false;
            }
            if (sameOriginApi) {
              const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
              if (!headers.has("Authorization")) headers.set("Authorization", "Bearer " + tok);
              return origFetch(input, { ...(init || {}), headers });
            }
            return origFetch(input, init);
          };
        })();`,
      });
    }
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: opts.viewport === "mobile" ? 2 : 1,
      mobile: opts.viewport === "mobile",
    });

    const targetUrl = `${cfg.baseUrl.replace(/\/+$/, "")}/?board=${encodeURIComponent(opts.boardId)}`;
    await cdp.send("Page.navigate", { url: targetUrl });

    // Wait for DeskFlow canvas/list & nodes to render
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (childDead) throw new Error("Chromium exited unexpectedly during snapshot");
      const evalRes = (await cdp.send("Runtime.evaluate", {
        expression: `Boolean(document.querySelector('[data-testid="canvas-node"], [data-testid="mobile-outline-item"], .df-stage')) && !document.querySelector('.df-login-stage')`,
        returnByValue: true,
      })) as { result?: { value?: boolean } };
      if (evalRes.result?.value) break;
      await new Promise((r) => setTimeout(r, 180));
    }
    await new Promise((r) => setTimeout(r, 550));

    const shot = (await cdp.send("Page.captureScreenshot", { format: "png" })) as { data: string };
    const absOut = path.resolve(opts.outPath);
    fs.mkdirSync(path.dirname(absOut), { recursive: true });
    fs.writeFileSync(absOut, Buffer.from(shot.data, "base64"));
    return { outPath: absOut, width, height };
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    cleanup();
  }
}
