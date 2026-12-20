import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DIST_DIR = path.join(ROOT, "dist");
const GO_BINARY = path.join(ROOT, "bin/desk-flow");
const CLI_WRAPPER = path.join(ROOT, "bin/desk-cli");
const CLI_BUNDLE = path.join(ROOT, "dist-cli/desk-cli.mjs");
const MAX_INITIAL_BUNDLE_GZIP_KB = 220;

function getFreePort() {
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

function makeNodeScryptHash(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 32).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

async function waitForHealth(baseUrl, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Smoke server did not become healthy within ${timeoutMs}ms`);
}

async function main() {
  // 1. Verify production build artifacts, Go binary, SW build tag alignment, and TRUE total initial gzip budget
  await fs.access(GO_BINARY, fsConstants.X_OK);
  await fs.access(CLI_WRAPPER, fsConstants.X_OK);
  await fs.access(CLI_BUNDLE, fsConstants.R_OK);
  const indexHtml = await fs.readFile(path.join(DIST_DIR, "index.html"), "utf8");
  const match = indexHtml.match(/assets\/index-([A-Za-z0-9_-]+)\.js/);
  assert.ok(match, "dist/index.html must reference assets/index-<hash>.js");
  const buildTag = match[1];
  const initialAssetPaths = new Set();
  for (const m of indexHtml.matchAll(/(?:src|href)="\/?(assets\/[^"]+\.(?:js|css))"/g)) {
    initialAssetPaths.add(m[1]);
  }
  assert.ok(initialAssetPaths.size > 0, "dist/index.html must reference initial assets");
  let entryGzipKb = 0;
  let totalInitialGzipKb = 0;
  for (const relAsset of initialAssetPaths) {
    const buf = await fs.readFile(path.join(DIST_DIR, relAsset));
    const kb = zlib.gzipSync(buf).length / 1024;
    totalInitialGzipKb += kb;
    if (relAsset === `assets/index-${buildTag}.js`) entryGzipKb = kb;
  }
  assert.ok(
    totalInitialGzipKb <= MAX_INITIAL_BUNDLE_GZIP_KB,
    `Total initial payload (${Array.from(initialAssetPaths).join(", ")}) gzip size ${totalInitialGzipKb.toFixed(1)} KB exceeds budget ${MAX_INITIAL_BUNDLE_GZIP_KB} KB`
  );

  const swText = await fs.readFile(path.join(DIST_DIR, "sw.js"), "utf8");
  assert.ok(!swText.includes("__DESKFLOW_BUILD__"), "dist/sw.js must not retain __DESKFLOW_BUILD__ placeholder");
  assert.ok(!swText.includes("__DESKFLOW_PRECACHE__"), "dist/sw.js must stamp critical precache asset list");
  assert.ok(swText.includes(buildTag), `dist/sw.js must contain stamped build tag ${buildTag}`);
  assert.ok(swText.includes("CardRichEditor-"), "dist/sw.js must precache CardRichEditor for cold-offline editing");
  assert.ok(!swText.includes("elk.bundled-"), "dist/sw.js must exclude oversized elk.bundled chunk from install precache");
  assert.ok(!swText.includes(".js.map"), "dist/sw.js must never precache sourcemaps");
  assert.ok(swText.includes('cache: "no-store"'), 'dist/sw.js navigate fetch must bypass HTTP cache with cache: "no-store"');
  assert.ok(
    indexHtml.includes(`name="deskflow-build" content="${buildTag}"`),
    `dist/index.html must stamp meta deskflow-build=${buildTag}`
  );
  assert.ok(
    indexHtml.includes('data-cfasync="false"'),
    'dist/index.html entry module script must carry data-cfasync="false" against Cloudflare Rocket Loader'
  );
  const iconTagMatch = indexHtml.match(/href="\/icon\.svg\?v=([0-9a-f]{8})"/);
  assert.ok(iconTagMatch, "dist/index.html must version /icon.svg with an 8-char content hash");
  const iconTag = iconTagMatch[1];
  assert.ok(
    indexHtml.includes(`href="/apple-touch-icon.png?v=${iconTag}"`),
    `dist/index.html must version /apple-touch-icon.png with v=${iconTag}`
  );
  const manifestText = await fs.readFile(path.join(DIST_DIR, "manifest.webmanifest"), "utf8");
  assert.ok(
    manifestText.includes(`"/icon-512.png?v=${iconTag}"`) && manifestText.includes(`"/icon.svg?v=${iconTag}"`),
    `dist/manifest.webmanifest must version icon URLs with v=${iconTag}`
  );
  assert.ok(
    swText.includes(`deskflow-shell-${buildTag}-${iconTag}`) && swText.includes(`"/icon.svg?v=${iconTag}"`),
    `dist/sw.js must rotate cache name and precache versioned icon URLs with ${iconTag}`
  );

  // 2. Smoke-test Go CLI user management subcommand against an isolated temp env file
  const tmpData = await fs.mkdtemp(path.join(os.tmpdir(), "deskflow-smoke-"));
  const pass = "Smoke-Test-Pass-2026!";
  const nodeHash = makeNodeScryptHash(pass);
  const tmpEnvPath = path.join(tmpData, "smoke.env");
  await fs.writeFile(
    tmpEnvPath,
    `AUTH_SECRET=${crypto.randomBytes(32).toString("hex")}\nAUTH_USERS='smoke|SmokeUser|${nodeHash}'\n`,
    { mode: 0o600 }
  );
  const cliOut = execFileSync(GO_BINARY, ["user", "list", "--env", tmpEnvPath, "--json"], {
    encoding: "utf8",
  });
  const cliUsers = JSON.parse(cliOut);
  assert.equal(cliUsers.length, 1);
  assert.equal(cliUsers[0].id, "smoke");
  assert.equal(cliUsers[0].label, "SmokeUser");

  // Mint a user-bound Bearer API token via Go CLI (only hash persisted in 0600 env)
  const tokOut = execFileSync(
    GO_BINARY,
    ["token", "add", "--user", "smoke", "--label", "smoke-cli", "--env", tmpEnvPath, "--no-restart", "--json"],
    { encoding: "utf8" }
  );
  const mintedTok = JSON.parse(tokOut);
  assert.ok(mintedTok.token && mintedTok.token.startsWith("dfk_"), "minted token must have dfk_ prefix");
  const envRaw = await fs.readFile(tmpEnvPath, "utf8");
  assert.ok(!envRaw.includes(mintedTok.token), "env file must never persist plaintext Bearer token");
  const apiTokensLine = envRaw
    .split(/\r?\n/)
    .find((l) => l.startsWith("AUTH_API_TOKENS="));
  assert.ok(apiTokensLine, "env file must record AUTH_API_TOKENS");
  const apiTokensVal = apiTokensLine.slice("AUTH_API_TOKENS=".length).trim();

  // 3. Boot compiled Go production server on an ephemeral port with Node-generated scrypt credentials
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const childEnv = {
    ...process.env,
    HOST: "127.0.0.1",
    PORT: String(port),
    DESKFLOW_DATA_DIR: tmpData,
    DESKFLOW_DIST_DIR: DIST_DIR,
    AUTH_SECRET: crypto.randomBytes(32).toString("hex"),
    AUTH_USERS: `smoke|SmokeUser|${nodeHash}`,
    AUTH_API_TOKENS: apiTokensVal,
  };
  delete childEnv.HTTP_PROXY;
  delete childEnv.HTTPS_PROXY;
  delete childEnv.ALL_PROXY;
  delete childEnv.http_proxy;
  delete childEnv.https_proxy;
  delete childEnv.all_proxy;

  const child = spawn(GO_BINARY, ["serve"], {
    cwd: ROOT,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });

  try {
    await waitForHealth(baseUrl);

    // GET & HEAD /api/health
    const getHealth = await fetch(`${baseUrl}/api/health`);
    assert.equal(getHealth.status, 200);
    assert.equal(getHealth.headers.get("x-deskflow-build"), buildTag);
    assert.deepEqual(await getHealth.json(), { ok: true });

    const headHealth = await fetch(`${baseUrl}/api/health`, { method: "HEAD" });
    assert.equal(headHealth.status, 200);
    assert.equal(headHealth.headers.get("x-deskflow-build"), buildTag);

    // Unauthenticated API gate
    const unauth = await fetch(`${baseUrl}/api/boards`);
    assert.equal(unauth.status, 401);
    const unauthDiag = await fetch(`${baseUrl}/api/diagnostics`);
    assert.equal(unauthDiag.status, 401);

    // Static anti-cache + security headers on /, /sw.js, and /manifest.webmanifest
    for (const staticPath of ["/", "/sw.js", "/manifest.webmanifest"]) {
      const res = await fetch(`${baseUrl}${staticPath}`);
      assert.equal(res.status, 200, `${staticPath} must return 200`);
      const cc = res.headers.get("cache-control") || "";
      assert.ok(cc.includes("no-store"), `${staticPath} Cache-Control must include no-store`);
      assert.equal(res.headers.get("cdn-cache-control"), "no-store", `${staticPath} must set CDN-Cache-Control: no-store`);
      assert.equal(res.headers.get("cloudflare-cdn-cache-control"), "no-store");
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      assert.equal(res.headers.get("x-frame-options"), "DENY");
      if (staticPath === "/") {
        const csp = res.headers.get("content-security-policy") || "";
        assert.ok(csp.includes("frame-ancestors 'none'"), "/ must include strict Content-Security-Policy");
      }
      if (staticPath === "/sw.js") {
        const body = await res.text();
        assert.ok(body.includes(buildTag), "served /sw.js must match buildTag");
      }
    }

    // Path traversal blocked before ServeMux redirects
    for (const badPath of ["/..%2fbackend/go.mod", "/%2e%2e%2fpackage.json"]) {
      const traversal = await fetch(`${baseUrl}${badPath}`, { redirect: "manual" });
      assert.equal(traversal.status, 403, `traversal ${badPath} must return 403`);
    }

    // Auth validation + Node-scrypt cross-compat login + cookie flags
    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: pass }),
    });
    assert.equal(badLogin.status, 400);

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "smoke", password: pass }),
    });
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers.get("set-cookie") || "";
    assert.ok(setCookie.includes("deskflow_session=") && setCookie.includes("HttpOnly"));
    const cookie = setCookie.split(";")[0];

    // Create board, save XSS payload -> bluemonday sanitized, stale expectedRev -> 409
    const createRes = await fetch(`${baseUrl}/api/boards`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ name: "Smoke Board" }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    const boardId = created.board.id;

    const putRes = await fetch(`${baseUrl}/api/boards/${boardId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        expectedRev: 1,
        root: {
          nodes: [
            {
              id: "n-1",
              html: '<p>Safe</p><script>alert(1)</script><img src=x onerror=alert(2)><a href="javascript:evil()">x</a>',
              title: "Safe",
              x: 0,
              y: 0,
              weight: 1,
              flow: "active",
              done: false,
              children: { nodes: [], edges: [] },
            },
          ],
          edges: [],
        },
      }),
    });
    assert.equal(putRes.status, 200);
    const saved = await putRes.json();
    const cleanHtml = saved.board.root.nodes[0].html;
    assert.ok(!cleanHtml.includes("<script") && !cleanHtml.includes("<img") && !cleanHtml.includes("javascript:"));

    const conflictRes = await fetch(`${baseUrl}/api/boards/${boardId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ expectedRev: 1, name: "Stale" }),
    });
    assert.equal(conflictRes.status, 409);

    // 4. Live E2E of desk-cli (uses argc wrapper when available, else runs bundled dist-cli directly so CI stays portable)
    const hasArgc = spawnSync("argc", ["--argc-version"], { stdio: "ignore" }).status === 0;
    const cliMode = hasArgc ? "argc-wrapper" : "node-bundle";
    const runDeskCli = (args, env) =>
      hasArgc
        ? execFileSync(CLI_WRAPPER, args, { env, encoding: "utf8" })
        : execFileSync(process.execPath, [CLI_BUNDLE, ...args], { env, encoding: "utf8" });
    const planYamlPath = path.join(tmpData, "smoke-plan.yaml");
    await fs.writeFile(
      planYamlPath,
      [
        "name: Smoke AI 作战盘",
        "stages:",
        "  - title: 阶段一 · 核查",
        "    tint: sky",
        "    nodes: [p1, p2]",
        "  - title: 阶段二 · 收尾",
        "    tint: mint",
        "    nodes: [p3]",
        "nodes:",
        "  - id: p1",
        "    orb: core",
        "    shape: pill",
        "    md: |",
        "      ### 采集基线",
        "      - [ ] 核对指标",
        "  - id: p2",
        "    orb: fuzzy",
        "    shape: decision",
        "    md: 是否需要扩容？",
        "  - id: p3",
        "    orb: clear",
        "    md: 输出结论报告",
        "edges:",
        "  - p1 -> p2 : 基线就绪",
        "  - p2 -> p3 : 否",
        "  - p2 -.-> p1 : 是，复测",
        "",
      ].join("\n"),
      "utf8"
    );
    const cliEnv = {
      ...childEnv,
      DESKFLOW_URL: baseUrl,
      DESKFLOW_TOKEN: mintedTok.token,
      DESKFLOW_SNAPSHOT_DIR: path.join(tmpData, "snapshots"),
    };
    const valOut = JSON.parse(runDeskCli(["validate", planYamlPath, "--json"], cliEnv));
    assert.equal(valOut.valid, true);
    assert.equal(valOut.spatial.overlaps, 0);

    const aiCreated = JSON.parse(runDeskCli(["create", planYamlPath, "--json"], cliEnv));
    assert.ok(aiCreated.id && aiCreated.url.includes(`?board=${aiCreated.id}`));

    const aiPatched = JSON.parse(
      runDeskCli(
        [
          "patch",
          aiCreated.id,
          "--expected-rev",
          "1",
          "--node",
          "p1",
          "--orb",
          "done",
          "--deadline",
          "2026-12-30",
          "--append-md",
          "已完成：[结论](https://docs.example.com/ok)",
          "--json",
        ],
        cliEnv
      )
    );
    assert.equal(aiPatched.rev, 2);

    const aiDeadlineCleared = JSON.parse(
      runDeskCli(
        ["patch", aiCreated.id, "--expected-rev", "2", "--node", "p1", "--deadline", "", "--json"],
        cliEnv
      )
    );
    assert.equal(aiDeadlineCleared.rev, 3);
    const clearedBoardRes = await fetch(`${baseUrl}/api/boards/${aiCreated.id}`, { headers: { Cookie: cookie } });
    const clearedBoard = await clearedBoardRes.json();
    const p1Node = clearedBoard.root.nodes.find((n) => n.id === "p1");
    assert.ok(!p1Node?.deadline, `--deadline "" must clear deadline, got ${JSON.stringify(p1Node?.deadline)}`);

    const aiStatus = JSON.parse(runDeskCli(["status", aiCreated.id, "--json"], cliEnv));
    assert.equal(aiStatus.rev, 3);

    // Verify bin/desk-cli works cleanly even when `argc` is absent from PATH
    const nodeBinDir = path.dirname(process.execPath);
    const argcLookup = spawnSync("which", ["argc"], { encoding: "utf8" });
    const argcDir = argcLookup.status === 0 ? path.dirname(argcLookup.stdout.trim()) : "";
    const noArgcPath = (process.env.PATH || "")
      .split(path.delimiter)
      .filter((dir) => dir && dir !== argcDir)
      .concat([nodeBinDir])
      .join(path.delimiter);
    const noArgcHelp = execFileSync(CLI_WRAPPER, ["--help"], {
      env: { ...cliEnv, PATH: noArgcPath, DESKFLOW_LOCALE: "en" },
      encoding: "utf8",
    });
    assert.ok(noArgcHelp.includes("desk-cli") && noArgcHelp.includes("Global flags:"), "bin/desk-cli --help failed without argc");
    const noArgcStatus = JSON.parse(
      execFileSync(CLI_WRAPPER, ["--url", baseUrl, "status", aiCreated.id, "--json"], {
        env: { ...cliEnv, PATH: noArgcPath },
        encoding: "utf8",
      })
    );
    assert.equal(noArgcStatus.rev, 3, "bin/desk-cli global flag + status failed without argc");

    const aiMapRaw = runDeskCli(["map", aiCreated.id, "--json"], cliEnv);
    const aiExportRaw = runDeskCli(["export", aiCreated.id, "--json"], cliEnv);
    for (const [label, rawText] of [["map", aiMapRaw], ["export", aiExportRaw]]) {
      assert.ok(
        !/(?:common\.untitled|common\.blankCard|ai\.diffCol|ai\.diffRow|toast\.ai)/.test(rawText),
        `desk-cli ${label} leaked bare i18n key: ${rawText.slice(0, 200)}`
      );
    }

    const aiQuery = JSON.parse(runDeskCli(["query", aiCreated.id, "--orb", "fuzzy", "--json"], cliEnv));
    assert.equal(aiQuery.count, 1);
    assert.equal(aiQuery.hits[0].id, "p2");

    const aiTriage = JSON.parse(runDeskCli(["triage", "--json"], cliEnv));
    assert.ok(Array.isArray(aiTriage.clarify) && aiTriage.clarify.length >= 1, "desk-cli triage must return clarify items");
    const aiSnaps = JSON.parse(runDeskCli(["snapshots", aiCreated.id, "--json"], cliEnv));
    assert.ok(Array.isArray(aiSnaps.snapshots), "desk-cli snapshots must return snapshot array");
    const aiTpl = JSON.parse(runDeskCli(["duplicate", aiCreated.id, "--as-template", "--json"], cliEnv));
    assert.equal(aiTpl.asTemplate, true);
    assert.ok(
      aiTpl.name.includes("Template") || aiTpl.name.includes("模板复用"),
      `Expected template board name, got ${aiTpl.name}`
    );

    // Verify multi-word AND search + workspace ZIP export + desk-cli backup + HTTP gzip
    const multiSearchRes = await fetch(
      `${baseUrl}/api/search?q=${encodeURIComponent("作战盘 扩容")}`,
      { headers: { Cookie: cookie } }
    );
    assert.equal(multiSearchRes.status, 200);
    const multiSearch = await multiSearchRes.json();
    assert.ok(multiSearch.hits.some((h) => h.nodeId === "p2"), "multi-word AND search must match p2");

    const zipOutPath = path.join(tmpData, "smoke-backup.zip");
    const backupOut = JSON.parse(runDeskCli(["backup", "--out", zipOutPath, "--json"], cliEnv));
    assert.equal(backupOut.ok, true);
    assert.ok(backupOut.bytes > 100);
    const zipRaw = await fs.readFile(zipOutPath);
    assert.equal(zipRaw[0], 0x50, "backup zip must start with PK signature");
    assert.equal(zipRaw[1], 0x4b, "backup zip must start with PK signature");

    // Verify desk-cli search, doctor, and full-workspace ZIP import restore
    const cliSearch = JSON.parse(runDeskCli(["search", "作战盘", "扩容", "--json"], cliEnv));
    assert.ok(cliSearch.hits.some((h) => h.nodeId === "p2"), "desk-cli search must find p2");
    const cliDoctor = JSON.parse(runDeskCli(["doctor", "--json"], cliEnv));
    assert.equal(cliDoctor.buildTag, buildTag);
    const cliZipImport = JSON.parse(runDeskCli(["import", zipOutPath, "--json"], cliEnv));
    assert.ok(cliZipImport.importedCount >= 2 && cliZipImport.activeBoardId, "desk-cli import .zip must restore boards");

    const gzipAsset = await fetch(`${baseUrl}/assets/index-${buildTag}.js`, {
      headers: { "Accept-Encoding": "gzip" },
    });
    assert.equal(gzipAsset.status, 200);
    assert.equal(gzipAsset.headers.get("content-encoding"), "gzip", "large JS asset must serve gzip");

    const aiArchived = JSON.parse(runDeskCli(["archive", aiCreated.id, "--json"], cliEnv));
    assert.equal(aiArchived.archived, true);

    // Verify authenticated /api/diagnostics and desk-cli atomic cross-board card transfer
    const diagRes = await fetch(`${baseUrl}/api/diagnostics`, { headers: { Cookie: cookie } });
    assert.equal(diagRes.status, 200);
    const diag = await diagRes.json();
    assert.equal(diag.buildTag, buildTag);
    assert.ok(diag.goroutines >= 1 && diag.cachedBoards >= 1, `unexpected diagnostics payload: ${JSON.stringify(diag)}`);

    const cliTransfer = JSON.parse(
      runDeskCli(["transfer", boardId, "--to", aiCreated.id, "--nodes", "n-1", "--json"], cliEnv)
    );
    assert.equal(cliTransfer.movedCount, 1);
    const destBoardRes = await fetch(`${baseUrl}/api/boards/${aiCreated.id}`, { headers: { Cookie: cookie } });
    const destBoard = await destBoardRes.json();
    assert.ok(destBoard.root.nodes.some((n) => n.title === "Safe"), "transferred card must exist in destination board");

    // 5. UI zero-restart token lifecycle + sibling-subdomain CSRF guard + desk-cli auth + immediate revocation
    const csrfBlocked = await fetch(`${baseUrl}/api/auth/tokens`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookie,
        Origin: "https://docs.example.com",
        "Sec-Fetch-Site": "same-site",
      },
      body: JSON.stringify({ label: "evil-subdomain" }),
    });
    assert.equal(csrfBlocked.status, 403, "sibling-subdomain CSRF on /api/auth/tokens must return 403");

    const uiTokCreate = await fetch(`${baseUrl}/api/auth/tokens`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ label: "ui-smoke" }),
    });
    assert.equal(uiTokCreate.status, 201);
    const uiTok = await uiTokCreate.json();
    assert.ok(uiTok.secret && uiTok.secret.startsWith("dfk_"));

    const tmpCliCfg = path.join(tmpData, "desk-cli-test.env");
    const authOut = JSON.parse(
      runDeskCli(
        ["auth", "--token", uiTok.secret, "--url", baseUrl, "--config", tmpCliCfg, "--json"],
        { ...childEnv, DESKFLOW_TOKEN: "" }
      )
    );
    assert.equal(authOut.ok, true);
    assert.equal(authOut.user.id, "smoke");

    const uiTokDel = await fetch(`${baseUrl}/api/auth/tokens/${uiTok.token.id}`, {
      method: "DELETE",
      headers: { Cookie: cookie },
    });
    assert.equal(uiTokDel.status, 200);
    const revokedProbe = await fetch(`${baseUrl}/api/boards`, {
      headers: { Authorization: `Bearer ${uiTok.secret}` },
    });
    assert.equal(revokedProbe.status, 401);

    console.log(
      `[smoke] OK — engine=go, build=${buildTag}, cli=${cliMode}, initialGzip=${totalInitialGzipKb.toFixed(1)}KB/${MAX_INITIAL_BUNDLE_GZIP_KB}KB (entry=${entryGzipKb.toFixed(1)}KB), desk-cli + UI zero-restart Token + AI Plan/Patch E2E passed.`
    );
  } catch (err) {
    if (stderr.trim()) console.error("[smoke] server stderr:\n" + stderr);
    throw err;
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await new Promise((resolve) => {
        const timer = globalThis.setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
          resolve();
        }, 3000);
        child.once("exit", () => {
          globalThis.clearTimeout(timer);
          resolve();
        });
      });
    }
    await fs.rm(tmpData, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("[smoke] FAILED:", err);
  process.exit(1);
});
