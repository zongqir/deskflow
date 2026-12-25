import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const SEMVER_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

function parseFlags(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out-dir" && argv[i + 1]) out.outDir = argv[++i];
    else if (arg === "--version" && argv[i + 1]) out.version = argv[++i];
    else if (arg === "--name" && argv[i + 1]) out.name = argv[++i];
    else throw new Error(`Unknown or incomplete flag: ${arg}`);
  }
  return out;
}

function buildReadme(pkgName) {
  return `# ${pkgName}

Standalone Node.js CLI for [DeskFlow](https://github.com/zongqir/deskflow) — compile YAML plans into zero-overlap spatial canvases, let humans drag cards and drop optical status orbs to steer priorities, and incrementally read diffs or patch progress per node.

Zero runtime dependencies (requires Node.js 22+).

## Quick Start

\`\`\`bash
# Run directly with npx
npx -y ${pkgName} auth --token dfk_xxx --url http://localhost:4321

# Or install globally (exposes both desk-cli and deskflow-cli)
npm i -g ${pkgName}
desk-cli --help
\`\`\`

## Three-Step AI Agent Setup

1. Create an API token inside DeskFlow (drawer -> bottom-left **API Tokens**) or via \`desk-flow token add --user alice --label agent\`.
2. Authenticate once (stores credentials in a \`0600\` config file):
   \`\`\`bash
   ${pkgName} auth --token dfk_xxx --url http://localhost:4321
   \`\`\`
3. Copy the companion skill from [\`skill/SKILL.md\`](https://github.com/zongqir/deskflow/blob/main/skill/SKILL.md) into your coding agent's skills directory.

## Key Commands

- \`validate <file|-> [--strict]\` — validate YAML/JSON plans and dry-run collision-free layout
- \`create <file|->\` — compile and create a board, returning its direct URL
- \`triage\` — cross-board triage (\`clarify\`, \`urgent\`, \`actionable\`, \`blocked\`)
- \`export <boardId> --diff\` — progressive 1-level view with full-tree diff and nested radar
- \`status <boardId>\` — fast \`rev\` check before executing the next card
- \`patch <boardId> --expected-rev <n> ...\` — node-level updates preserving manual coordinates
- \`backup --out <file.zip>\` — full workspace ZIP backup

## Links

- Live demo (zero sign-up): https://deskflow.zongqir.com
- Source & self-hosting guide: https://github.com/zongqir/deskflow
- License: MIT + NO CLAUDE License (MITNC-1.0)
`;
}

function main() {
  const flags = parseFlags(process.argv.slice(2));
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const outDir = path.resolve(ROOT, flags.outDir || ".tmp/npm-cli-pkg");
  const rawVersion = flags.version || process.env.NPM_PACKAGE_VERSION || rootPkg.version;
  const version = String(rawVersion).trim().replace(/^v/, "");
  const name = String(flags.name || process.env.NPM_PACKAGE_NAME || "deskflow-cli").trim();

  if (!SEMVER_RE.test(version)) {
    throw new Error(`Invalid semver version "${version}" (expected X.Y.Z or X.Y.Z-prerelease)`);
  }
  if (!name) {
    throw new Error("Package name cannot be empty");
  }

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const outBundle = path.join(outDir, "desk-cli.mjs");
  const esbuildBin = path.join(ROOT, "node_modules/.bin/esbuild");
  const banner =
    '#!/usr/bin/env node\nimport { createRequire as __dfCreateRequire } from "node:module"; const require = __dfCreateRequire(import.meta.url);';
  const res = spawnSync(
    esbuildBin,
    [
      path.join(ROOT, "cli/index.ts"),
      "--bundle",
      "--platform=node",
      "--format=esm",
      "--minify",
      `--banner:js=${banner}`,
      `--outfile=${outBundle}`,
    ],
    { cwd: ROOT, stdio: "inherit" }
  );
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
  fs.chmodSync(outBundle, 0o755);

  fs.copyFileSync(path.join(ROOT, "LICENSE"), path.join(outDir, "LICENSE"));
  fs.writeFileSync(path.join(outDir, "README.md"), buildReadme(name), "utf8");

  const pkg = {
    name,
    version,
    description:
      "Human-in-the-loop spatial canvas CLI for DeskFlow — compile YAML plans, read semantic diffs, and patch progress per node.",
    license: "SEE LICENSE IN LICENSE",
    type: "module",
    engines: { node: ">=22" },
    bin: {
      "desk-cli": "./desk-cli.mjs",
      "deskflow-cli": "./desk-cli.mjs",
    },
    files: ["desk-cli.mjs", "README.md", "LICENSE"],
    keywords: [
      "deskflow",
      "cli",
      "ai-agent",
      "whiteboard",
      "mindmap",
      "spatial-canvas",
      "workflow",
    ],
    homepage: "https://deskflow.zongqir.com",
    repository: {
      type: "git",
      url: "git+https://github.com/zongqir/deskflow.git",
    },
    bugs: {
      url: "https://github.com/zongqir/deskflow/issues",
    },
  };
  fs.writeFileSync(path.join(outDir, "package.json"), JSON.stringify(pkg, null, 2) + "\n", "utf8");
  const sizeKb = Math.round(fs.statSync(outBundle).size / 1024);
  console.log(`[pack:cli-npm] OK — ${name}@${version} -> ${outDir} (desk-cli.mjs ${sizeKb} KB)`);
}

main();
