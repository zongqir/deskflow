import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/** Automatically stamp dist/sw.js with the current entry bundle hash so SW caches rotate on every build */
function injectSwBuildVersion(): Plugin {
  let resolvedOutDir = "dist";
  return {
    name: "deskflow-sw-build-version",
    configResolved(cfg) {
      resolvedOutDir = cfg.build.outDir || "dist";
    },
    closeBundle() {
      const distDir = path.resolve(__dirname, resolvedOutDir);
      const indexPath = path.join(distDir, "index.html");
      const swPath = path.join(distDir, "sw.js");
      if (!fs.existsSync(indexPath) || !fs.existsSync(swPath)) return;
      const html = fs.readFileSync(indexPath, "utf8");
      const match = html.match(/assets\/index-([A-Za-z0-9_-]+)\.js/);
      const buildTag = match ? match[1] : Date.now().toString(36);
      const iconHasher = crypto.createHash("sha256");
      for (const rel of ["icon.svg", "icon-192.png", "icon-512.png", "apple-touch-icon.png"]) {
        const p = path.join(distDir, rel);
        if (fs.existsSync(p)) {
          iconHasher.update(rel);
          iconHasher.update(fs.readFileSync(p));
        }
      }
      const iconTag = iconHasher.digest("hex").slice(0, 8);
      const nextHtml = html
        .replace(/__DESKFLOW_BUILD__/g, buildTag)
        .replace(/href="\/(icon\.svg|apple-touch-icon\.png)"/g, `href="/$1?v=${iconTag}"`)
        .replace(/<script type="module" /g, '<script data-cfasync="false" type="module" ');
      if (nextHtml !== html) {
        fs.writeFileSync(indexPath, nextHtml, "utf8");
      }
      const manifestPath = path.join(distDir, "manifest.webmanifest");
      if (fs.existsSync(manifestPath)) {
        const manifestSource = fs.readFileSync(manifestPath, "utf8");
        const nextManifest = manifestSource.replace(
          /"\/(icon\.svg|icon-192\.png|icon-512\.png)"/g,
          `"/$1?v=${iconTag}"`
        );
        if (nextManifest !== manifestSource) {
          fs.writeFileSync(manifestPath, nextManifest, "utf8");
        }
      }
      const CRITICAL_PREFIXES = [
        "index-",
        "locale-",
        "vendor-react-",
        "vendor-icons-",
        "InfiniteCanvas-",
        "MobileListView-",
        "CardEditor-",
        "edgeRouting-",
        "mobileOutline-",
      ];
      const EXCLUDED_PREFIXES = [
        "elk.bundled-",
        "canvasImageExport-",
        "vendor-screenshot-",
      ];
      const assetsDir = path.join(distDir, "assets");
      const precacheAssets: string[] = [];
      const deferredPrecacheAssets: string[] = [];
      if (fs.existsSync(assetsDir)) {
        for (const name of fs.readdirSync(assetsDir).sort()) {
          if (!/\.(js|css)$/.test(name)) continue;
          if (!EXCLUDED_PREFIXES.some((p) => name.startsWith(p))) {
            const url = `/assets/${name}`;
            if (CRITICAL_PREFIXES.some((p) => name.startsWith(p))) {
              precacheAssets.push(url);
            } else {
              deferredPrecacheAssets.push(url);
            }
          }
          const fullPath = path.join(assetsDir, name);
          const raw = fs.readFileSync(fullPath);
          if (raw.byteLength < 1024) continue;
          const gz = zlib.gzipSync(raw, { level: 9 });
          if (gz.byteLength < raw.byteLength) {
            fs.writeFileSync(`${fullPath}.gz`, gz);
          }
          const br = zlib.brotliCompressSync(raw, {
            params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
          });
          if (br.byteLength < raw.byteLength) {
            fs.writeFileSync(`${fullPath}.br`, br);
          }
        }
      }
      const swSource = fs.readFileSync(swPath, "utf8");
      const stamped = swSource
        .replace(/deskflow-shell-__DESKFLOW_BUILD__/g, `deskflow-shell-${buildTag}-${iconTag}`)
        .replace(/__DESKFLOW_BUILD__/g, buildTag)
        .replace(/"\/(icon\.svg|icon-192\.png|icon-512\.png)"/g, `"/$1?v=${iconTag}"`)
        .replace(/\/\*__DESKFLOW_PRECACHE__\*\/\[\]/g, JSON.stringify(precacheAssets))
        .replace(/\/\*__DESKFLOW_DEFERRED_PRECACHE__\*\/\[\]/g, JSON.stringify(deferredPrecacheAssets));
      if (stamped !== swSource) {
        fs.writeFileSync(swPath, stamped, "utf8");
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), injectSwBuildVersion()],
  server: {
    host: "0.0.0.0",
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4321",
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: "hidden",
    rollupOptions: {
      output: {
        manualChunks(id) {
          const norm = id.replace(/\\/g, "/");
          if (norm.includes("/shared/i18n/locales/en/")) {
            return "locale-en";
          }
          if (norm.includes("/shared/i18n/locales/zh/")) {
            return "locale-zh";
          }
          if (!norm.includes("/node_modules/")) return;
          if (
            norm.includes("/node_modules/react/") ||
            norm.includes("/node_modules/react-dom/") ||
            norm.includes("/node_modules/scheduler/")
          ) {
            return "vendor-react";
          }
          if (norm.includes("/node_modules/lucide-react/")) {
            return "vendor-icons";
          }
          if (norm.includes("/node_modules/modern-screenshot/")) {
            return "vendor-screenshot";
          }
        },
      },
    },
  },
});
