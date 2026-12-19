import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(ROOT, "dist-pages");

fs.rmSync(OUT_DIR, { recursive: true, force: true });

const env = {
  ...process.env,
  VITE_STANDALONE_DEMO: "1",
  VITE_PUBLIC_REPO_URL: process.env.VITE_PUBLIC_REPO_URL || "https://github.com/zongqir/deskflow",
};

const res = spawnSync("npx", ["vite", "build", "--outDir", "dist-pages"], {
  cwd: ROOT,
  env,
  stdio: "inherit",
});
if (res.status !== 0) {
  process.exit(res.status ?? 1);
}

// Strip sourcemaps and pre-compressed sidecars so Cloudflare Pages serves clean public assets only.
const assetsDir = path.join(OUT_DIR, "assets");
if (fs.existsSync(assetsDir)) {
  for (const name of fs.readdirSync(assetsDir)) {
    if (name.endsWith(".map") || name.endsWith(".gz") || name.endsWith(".br")) {
      fs.rmSync(path.join(assetsDir, name), { force: true });
    }
  }
}

const swText = fs.readFileSync(path.join(OUT_DIR, "sw.js"), "utf8");
if (swText.includes("__DESKFLOW_BUILD__")) {
  console.error("[build:pages] ERROR: dist-pages/sw.js still contains __DESKFLOW_BUILD__");
  process.exit(1);
}

fs.writeFileSync(
  path.join(OUT_DIR, "_headers"),
  [
    "/",
    "  Cache-Control: no-store, no-cache, must-revalidate, max-age=0",
    "  CDN-Cache-Control: no-store",
    "  Cloudflare-CDN-Cache-Control: no-store",
    "  X-Content-Type-Options: nosniff",
    "  X-Frame-Options: DENY",
    "  Referrer-Policy: strict-origin-when-cross-origin",
    "/index.html",
    "  Cache-Control: no-store, no-cache, must-revalidate, max-age=0",
    "  CDN-Cache-Control: no-store",
    "  Cloudflare-CDN-Cache-Control: no-store",
    "  X-Frame-Options: DENY",
    "/sw.js",
    "  Cache-Control: no-store, no-cache, must-revalidate, max-age=0",
    "  CDN-Cache-Control: no-store",
    "  Cloudflare-CDN-Cache-Control: no-store",
    "/manifest.webmanifest",
    "  Cache-Control: no-store, no-cache, must-revalidate, max-age=0",
    "  CDN-Cache-Control: no-store",
    "  Cloudflare-CDN-Cache-Control: no-store",
    "/assets/*",
    "  Cache-Control: public, max-age=31536000, immutable",
    "",
  ].join("\n"),
  "utf8"
);

fs.writeFileSync(path.join(OUT_DIR, "_redirects"), "/api/* /404 404\n/* /index.html 200\n", "utf8");
console.log("[build:pages] OK — standalone static bundle ready in dist-pages/");
