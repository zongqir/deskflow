import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const STAMP_DIR = path.join(ROOT, ".tmp");

const IGNORED_DIRS = new Set([
  "node_modules",
  "dist",
  "dist-cli",
  "dist-server",
  ".releases",
  ".tmp",
  "data",
  ".git",
]);

function isGoInput(relPath) {
  const base = path.basename(relPath);
  return relPath.endsWith(".go") || base === "go.mod" || base === "go.sum";
}

const SCOPES = {
  web: {
    entries: [
      "index.html",
      "vite.config.ts",
      "tsconfig.json",
      "package.json",
      "package-lock.json",
      "public",
      "shared",
      "src",
      "contracts",
    ],
    filter: null,
    cmd: ["npm", ["run", "build:web"]],
    artifactOk: () => {
      const htmlPath = path.join(ROOT, "dist/index.html");
      const swPath = path.join(ROOT, "dist/sw.js");
      if (!fs.existsSync(htmlPath) || !fs.existsSync(swPath)) return false;
      const html = fs.readFileSync(htmlPath, "utf8");
      const match = html.match(/assets\/index-([A-Za-z0-9_-]+)\.js/);
      if (!match) return false;
      const sw = fs.readFileSync(swPath, "utf8");
      return sw.includes(`deskflow-shell-${match[1]}`);
    },
  },
  "go-build": {
    entries: ["backend", "contracts"],
    filter: (relPath) => !relPath.startsWith("backend/") || isGoInput(relPath),
    cmd: ["npm", ["run", "build:go"]],
    artifactOk: () => {
      const binPath = path.join(ROOT, "bin/desk-flow");
      try {
        fs.accessSync(binPath, fs.constants.X_OK);
        return true;
      } catch {
        return false;
      }
    },
  },
  "go-test": {
    entries: ["backend", "contracts"],
    filter: (relPath) => !relPath.startsWith("backend/") || isGoInput(relPath),
    cmd: ["npm", ["run", "test:go"]],
    artifactOk: () => true,
  },
  cli: {
    entries: ["cli", "shared", "src/domain", "package.json", "package-lock.json"],
    filter: null,
    cmd: ["npm", ["run", "build:cli"]],
    artifactOk: () => fs.existsSync(path.join(ROOT, "dist-cli/desk-cli.mjs")),
  },
};

function collectFiles(absPath, relPrefix, filter, out) {
  if (!fs.existsSync(absPath)) return;
  const st = fs.statSync(absPath);
  if (st.isFile()) {
    if (!filter || filter(relPrefix)) out.push(relPrefix);
    return;
  }
  if (!st.isDirectory()) return;
  for (const entry of fs.readdirSync(absPath, { withFileTypes: true })) {
    if (entry.isDirectory() && IGNORED_DIRS.has(entry.name)) continue;
    const childRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    const childAbs = path.join(absPath, entry.name);
    if (entry.isDirectory()) {
      collectFiles(childAbs, childRel, filter, out);
    } else if (entry.isFile() && (!filter || filter(childRel))) {
      out.push(childRel);
    }
  }
}

function computeHash(scopeName) {
  const cfg = SCOPES[scopeName];
  const files = [];
  for (const entry of cfg.entries) {
    collectFiles(path.join(ROOT, entry), entry, cfg.filter, files);
  }
  files.sort();
  const h = crypto.createHash("sha256");
  for (const relPath of files) {
    const absPath = path.join(ROOT, relPath);
    const data = fs.readFileSync(absPath);
    h.update(relPath);
    h.update("\0");
    h.update(String(data.length));
    h.update("\0");
    h.update(data);
    h.update("\0");
  }
  return h.digest("hex");
}

function stampPath(scopeName) {
  return path.join(STAMP_DIR, `fp-${scopeName}.sha256`);
}

function readStamp(scopeName) {
  const p = stampPath(scopeName);
  if (!fs.existsSync(p)) return null;
  return fs.readFileSync(p, "utf8").trim() || null;
}

function writeStamp(scopeName, hash) {
  fs.mkdirSync(STAMP_DIR, { recursive: true });
  const target = stampPath(scopeName);
  const tmp = `${target}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, `${hash}\n`, "utf8");
  fs.renameSync(tmp, target);
}

function isFresh(scopeName) {
  const cfg = SCOPES[scopeName];
  const cur = computeHash(scopeName);
  return readStamp(scopeName) === cur && cfg.artifactOk();
}

function stampScope(scopeName, expectedHash = null) {
  const cfg = SCOPES[scopeName];
  const cur = computeHash(scopeName);
  if (expectedHash && expectedHash !== cur) {
    console.warn(`[build-cache] ${scopeName} inputs changed mid-run; skipping stamp`);
    return false;
  }
  if (!cfg.artifactOk()) {
    console.warn(`[build-cache] ${scopeName} artifact check failed; skipping stamp`);
    return false;
  }
  writeStamp(scopeName, cur);
  return true;
}

function ensureScope(scopeName) {
  if (isFresh(scopeName)) {
    console.log(`[build-cache] ${scopeName} hit (reusing artifact)`);
    return;
  }
  const cfg = SCOPES[scopeName];
  const before = computeHash(scopeName);
  const [bin, args] = cfg.cmd;
  const res = spawnSync(bin, args, { cwd: ROOT, stdio: "inherit" });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
  stampScope(scopeName, before);
}

function requireScope(scopeName) {
  if (!scopeName || !Object.prototype.hasOwnProperty.call(SCOPES, scopeName)) {
    console.error(`Usage: node scripts/build-cache.mjs <hash|check|stamp|ensure> <${Object.keys(SCOPES).join("|")}> | ensure-ui`);
    process.exit(1);
  }
}

const [action, scopeArg, expectedArg] = process.argv.slice(2);
switch (action) {
  case "hash":
    requireScope(scopeArg);
    console.log(computeHash(scopeArg));
    break;
  case "check":
    requireScope(scopeArg);
    process.exit(isFresh(scopeArg) ? 0 : 1);
    break;
  case "stamp":
    requireScope(scopeArg);
    process.exit(stampScope(scopeArg, expectedArg || null) ? 0 : 1);
    break;
  case "ensure":
    requireScope(scopeArg);
    ensureScope(scopeArg);
    break;
  case "ensure-ui":
    ensureScope("web");
    ensureScope("go-build");
    ensureScope("cli");
    break;
  default:
    requireScope(null);
}
