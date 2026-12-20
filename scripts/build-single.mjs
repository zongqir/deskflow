import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DIST_SRC = path.join(ROOT, "dist");
const EMBED_DIR = path.join(ROOT, "backend/internal/webui/dist");
const OUT_BIN = path.join(ROOT, "bin/desk-flow-standalone");

function removeMaps(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) removeMaps(full);
    else if (entry.name.endsWith(".map")) fs.rmSync(full, { force: true });
  }
}

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { stdio: "inherit", cwd: ROOT, ...opts });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

function main() {
  if (!fs.existsSync(path.join(DIST_SRC, "index.html"))) {
    run("npm", ["run", "build:web"]);
  }
  fs.rmSync(EMBED_DIR, { recursive: true, force: true });
  try {
    fs.cpSync(DIST_SRC, EMBED_DIR, { recursive: true });
    removeMaps(EMBED_DIR);
    fs.mkdirSync(path.dirname(OUT_BIN), { recursive: true });
    const tmpBin = `${OUT_BIN}.new`;
    run("go", ["build", "-tags", "embed_dist", "-trimpath", "-ldflags=-s -w", "-o", tmpBin, "./cmd/desk-flow"], {
      cwd: path.join(ROOT, "backend"),
      env: { ...process.env, GOTOOLCHAIN: "local", CGO_ENABLED: "0" },
    });
    fs.renameSync(tmpBin, OUT_BIN);
    console.log(`[build:single] Built standalone embedded binary: ${OUT_BIN}`);
  } finally {
    fs.rmSync(EMBED_DIR, { recursive: true, force: true });
  }
}

main();
