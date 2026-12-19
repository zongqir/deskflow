import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const MAX_TS_LINES = 500;
const MAX_GO_LINES = 500;
const MAX_CSS_LINES = 600;
const WARN_TS_LINES = 480;
const WARN_GO_LINES = 480;
const WARN_CSS_LINES = 575;

const errors = [];
const warnings = [];
const stats = {
  tsFiles: 0,
  goFiles: 0,
  cssFiles: 0,
  largestTs: { file: "", lines: 0 },
  largestGo: { file: "", lines: 0 },
  largestCss: { file: "", lines: 0 },
};

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function rel(absPath) {
  return path.relative(ROOT, absPath).split(path.sep).join("/");
}

function extractImports(content) {
  const specs = [];
  const staticRe = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g;
  const dynamicRe = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;
  let m;
  while ((m = staticRe.exec(content)) !== null) {
    specs.push(m[1]);
  }
  while ((m = dynamicRe.exec(content)) !== null) {
    specs.push(m[1]);
  }
  return specs;
}

function resolveRelativeTarget(fromFile, spec) {
  if (!spec.startsWith(".")) return null;
  const resolved = path.resolve(path.dirname(fromFile), spec);
  return rel(resolved).replace(/\.(js|ts|tsx)$/, "");
}

// 1. Audit TS/TSX file sizes and strict one-way import boundaries
for (const rootDir of ["shared", "src", "cli"]) {
  const files = walk(path.join(ROOT, rootDir)).filter((f) => /\.(ts|tsx)$/.test(f));
  for (const file of files) {
    const r = rel(file);
    const content = fs.readFileSync(file, "utf8");
    const lineCount = content.split("\n").length;
    stats.tsFiles += 1;
    if (lineCount > stats.largestTs.lines) {
      stats.largestTs = { file: r, lines: lineCount };
    }
    if (lineCount > MAX_TS_LINES) {
      errors.push(`[size] ${r} has ${lineCount} lines (hard limit: ${MAX_TS_LINES})`);
    } else if (lineCount >= WARN_TS_LINES) {
      warnings.push(`${r} (${lineCount}/${MAX_TS_LINES})`);
    }

    const imports = extractImports(content);
    for (const spec of imports) {
      const targetRel = resolveRelativeTarget(file, spec);

      if (r.startsWith("shared/")) {
        if (
          spec.startsWith("node:") ||
          spec === "react" ||
          spec === "react-dom" ||
          spec === "dompurify" ||
          spec === "sanitize-html" ||
          spec === "zod" ||
          targetRel?.startsWith("src/") ||
          targetRel?.startsWith("server/") ||
          targetRel?.startsWith("backend/")
        ) {
          errors.push(`[boundary] shared/ module ${r} must not import "${spec}"`);
        }
      }

      if (r.startsWith("src/domain/")) {
        if (
          spec === "react" ||
          spec === "react-dom" ||
          targetRel?.startsWith("server/") ||
          targetRel?.startsWith("backend/") ||
          targetRel?.startsWith("src/components/") ||
          targetRel?.startsWith("src/canvas/") ||
          targetRel?.startsWith("src/hooks/") ||
          targetRel?.startsWith("src/api/") ||
          targetRel?.startsWith("src/store/")
        ) {
          errors.push(`[boundary] src/domain/ module ${r} must stay pure (found import "${spec}")`);
        }
      }

      if (r.startsWith("src/hooks/")) {
        if (targetRel?.startsWith("src/components/")) {
          errors.push(`[boundary] src/hooks/ module ${r} must not import component "${spec}"`);
        }
      }

      if (r.startsWith("src/")) {
        if (
          spec === "sanitize-html" ||
          spec === "jsdom" ||
          targetRel?.startsWith("server/") ||
          targetRel?.startsWith("backend/")
        ) {
          errors.push(`[boundary] frontend module ${r} must not import backend dependency "${spec}"`);
        }
      }

      if (r.startsWith("cli/")) {
        if (
          spec === "react" ||
          spec === "react-dom" ||
          targetRel?.startsWith("src/components/") ||
          targetRel?.startsWith("src/canvas/") ||
          targetRel?.startsWith("src/hooks/") ||
          targetRel?.startsWith("src/api/") ||
          targetRel?.startsWith("src/store/") ||
          targetRel?.startsWith("server/") ||
          targetRel?.startsWith("backend/")
        ) {
          errors.push(`[boundary] cli/ module ${r} must not import UI/backend dependency "${spec}"`);
        }
      }
    }

    if (r.startsWith("src/") && !r.startsWith("src/api/") && r !== "src/main.tsx") {
      if (/(?<![.\w$])fetch\s*\(/.test(content)) {
        errors.push(`[boundary] ${r} must route HTTP calls through src/api/client.ts instead of calling fetch() directly`);
      }
    }
  }
}

// 2. Audit Go source file sizes (non-test) and internal package layering
const goFiles = walk(path.join(ROOT, "backend")).filter(
  (f) => f.endsWith(".go") && !f.endsWith("_test.go")
);
for (const file of goFiles) {
  const r = rel(file);
  const content = fs.readFileSync(file, "utf8");
  const lineCount = content.split("\n").length;
  stats.goFiles += 1;
  if (lineCount > stats.largestGo.lines) {
    stats.largestGo = { file: r, lines: lineCount };
  }
  if (lineCount > MAX_GO_LINES) {
    errors.push(`[size] ${r} has ${lineCount} lines (hard limit: ${MAX_GO_LINES})`);
  } else if (lineCount >= WARN_GO_LINES) {
    warnings.push(`${r} (${lineCount}/${MAX_GO_LINES})`);
  }

  if (r.startsWith("backend/internal/model/")) {
    if (content.includes("backend/internal/httpapi") || content.includes("backend/internal/storage")) {
      errors.push(`[boundary] Go model package ${r} must not depend on httpapi or storage`);
    }
  }
  if (
    r.startsWith("backend/internal/sanitize/") ||
    r.startsWith("backend/internal/markdown/") ||
    r.startsWith("backend/internal/aiplan/")
  ) {
    if (content.includes("backend/internal/httpapi") || content.includes("backend/internal/storage")) {
      errors.push(`[boundary] Go pure package ${r} must not depend on httpapi or storage`);
    }
  }
}

// 3. Audit CSS partial sizes & undefined static CSS custom properties
const cssFiles = walk(path.join(ROOT, "src/styles")).filter((f) => f.endsWith(".css"));
const declaredCssVars = new Set();
const cssTexts = [];
for (const file of cssFiles) {
  const r = rel(file);
  const content = fs.readFileSync(file, "utf8");
  cssTexts.push({ r, content });
  const lineCount = content.split("\n").length;
  stats.cssFiles += 1;
  if (lineCount > stats.largestCss.lines) {
    stats.largestCss = { file: r, lines: lineCount };
  }
  if (lineCount > MAX_CSS_LINES) {
    errors.push(`[size] ${r} has ${lineCount} lines (hard limit: ${MAX_CSS_LINES})`);
  } else if (lineCount >= WARN_CSS_LINES) {
    warnings.push(`${r} (${lineCount}/${MAX_CSS_LINES})`);
  }
  for (const m of content.matchAll(/(--[a-z0-9-]+)\s*:/gi)) {
    declaredCssVars.add(m[1]);
  }
}
for (const { r, content } of cssTexts) {
  for (const m of content.matchAll(/var\(\s*(--[a-z0-9-]+)\s*\)/gi)) {
    if (!declaredCssVars.has(m[1])) {
      errors.push(`[css-var] ${r} references undefined CSS variable ${m[1]} without fallback`);
    }
  }
}
const themeCssPath = path.join(ROOT, "src/styles/theme.css");
if (fs.existsSync(themeCssPath)) {
  const themeText = fs.readFileSync(themeCssPath, "utf8");
  for (const { r } of cssTexts) {
    const base = path.basename(r);
    if (base === "theme.css") continue;
    if (!themeText.includes(`./${base}`)) {
      errors.push(`[css-import] src/styles/theme.css is missing @import "./${base}"`);
    }
  }
}

// 3b. Audit verification suite script sizes (prevent monolithic verify-ui drift)
for (const scriptFile of [
  path.join(ROOT, "scripts/verify-ui.mjs"),
  ...walk(path.join(ROOT, "scripts/verify-ui")).filter((f) => f.endsWith(".mjs")),
]) {
  if (!fs.existsSync(scriptFile)) continue;
  const r = rel(scriptFile);
  const lineCount = fs.readFileSync(scriptFile, "utf8").split("\n").length;
  if (lineCount > MAX_TS_LINES) {
    errors.push(`[size] ${r} has ${lineCount} lines (hard limit: ${MAX_TS_LINES})`);
  }
}

// 4. Verify Service Worker build-tag placeholder and executable bits on committed CLI/ops scripts
const swSource = fs.readFileSync(path.join(ROOT, "public/sw.js"), "utf8");
if (!swSource.includes("__DESKFLOW_BUILD__")) {
  errors.push("[sw] public/sw.js must preserve the __DESKFLOW_BUILD__ placeholder");
}
for (const execRel of ["bin/desk-cli"]) {
  const full = path.join(ROOT, execRel);
  if (!fs.existsSync(full)) {
    errors.push(`[exec] Missing required executable script: ${execRel}`);
    continue;
  }
  try {
    fs.accessSync(full, fs.constants.X_OK);
  } catch {
    errors.push(`[exec] ${execRel} must have executable bit (+x) set in filesystem and git index`);
  }
}

// 5. Verify cross-language contract schema & fixtures integrity
const schemaPath = path.join(ROOT, "contracts/board.schema.json");
const roundtripPath = path.join(ROOT, "contracts/fixtures/board-roundtrip.json");
const xssPath = path.join(ROOT, "contracts/fixtures/xss-cases.json");
const goldenPath = path.join(ROOT, "contracts/fixtures/markdown-golden.json");
const triagePath = path.join(ROOT, "contracts/fixtures/triage-cases.json");
const aiPlanSchemaPath = path.join(ROOT, "contracts/ai-plan.schema.json");
const aiPlanValidPath = path.join(ROOT, "contracts/fixtures/ai-plan-valid.json");
const aiPlanCasesPath = path.join(ROOT, "contracts/fixtures/ai-plan-cases.json");
for (const reqFile of [
  schemaPath,
  roundtripPath,
  xssPath,
  goldenPath,
  triagePath,
  aiPlanSchemaPath,
  aiPlanValidPath,
  aiPlanCasesPath,
]) {
  if (!fs.existsSync(reqFile)) {
    errors.push(`[contracts] Missing required cross-language contract file: ${rel(reqFile)}`);
  } else {
    try {
      JSON.parse(fs.readFileSync(reqFile, "utf8"));
    } catch (e) {
      errors.push(`[contracts] Invalid JSON in ${rel(reqFile)}: ${String(e)}`);
    }
  }
}

const isCI = process.env.CI === "true" || process.env.CI === "1";
let schemaCheckStatus = "json-parsed";
const runSchemaCheck = (sp, fp, label) => {
  const res = spawnSync("check-jsonschema", ["--schemafile", sp, fp], { encoding: "utf8" });
  if (res.error && res.error.code === "ENOENT") {
    if (isCI) {
      errors.push("[contracts] check-jsonschema is required in CI (fail-closed) but was not found on PATH");
    }
    schemaCheckStatus = "check-jsonschema-unavailable";
    return false;
  }
  if (res.status !== 0) {
    errors.push(
      `[contracts] check-jsonschema failed on ${label}: ${(res.stderr || res.stdout || "").trim()}`
    );
  } else if (schemaCheckStatus !== "check-jsonschema-unavailable") {
    schemaCheckStatus = "check-jsonschema-ok";
  }
  return true;
};

for (const [sp, fp, label] of [
  [schemaPath, roundtripPath, "board-roundtrip.json"],
  [aiPlanSchemaPath, aiPlanValidPath, "ai-plan-valid.json"],
]) {
  if (fs.existsSync(sp) && fs.existsSync(fp)) {
    if (!runSchemaCheck(sp, fp, label)) break;
  }
}

if (schemaCheckStatus === "check-jsonschema-ok" && fs.existsSync(triagePath)) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deskflow-schema-"));
  try {
    const triage = JSON.parse(fs.readFileSync(triagePath, "utf8"));
    const boards = Array.isArray(triage.boards) ? triage.boards : [];
    if (boards.length === 0) {
      errors.push("[contracts] triage-cases.json must contain at least one board fixture");
    }
    for (let i = 0; i < boards.length; i++) {
      const boardFile = path.join(tmpDir, `triage-board-${i}.json`);
      fs.writeFileSync(boardFile, JSON.stringify(boards[i]), "utf8");
      runSchemaCheck(schemaPath, boardFile, `triage-cases.json#boards[${i}]`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

if (errors.length > 0) {
  console.error("[arch:check] FAILED with " + errors.length + " violation(s):");
  for (const e of errors) console.error("  - " + e);
  process.exit(1);
}

if (warnings.length > 0) {
  console.log(`[arch:warn] Near line ceiling (>=${WARN_TS_LINES}/${MAX_TS_LINES} or >=${WARN_CSS_LINES}/${MAX_CSS_LINES}): ${warnings.join(", ")}`);
}

console.log(
  `[arch:check] OK — ${stats.tsFiles} TS/TSX (max: ${stats.largestTs.file} ${stats.largestTs.lines}/${MAX_TS_LINES}), ` +
    `${stats.goFiles} Go (max: ${stats.largestGo.file} ${stats.largestGo.lines}/${MAX_GO_LINES}), ` +
    `${stats.cssFiles} CSS (max: ${stats.largestCss.file} ${stats.largestCss.lines}/${MAX_CSS_LINES}), ` +
    `contracts=${schemaCheckStatus}, boundaries & SW clean.`
);
