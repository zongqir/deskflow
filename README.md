**English** | [简体中文](README.zh-CN.md)

# <img src="public/icon.svg" width="34" height="34" align="absmiddle" alt="DeskFlow icon" /> DeskFlow

**Mind-map keyboard flow meets a freeform whiteboard — without a single form.**

Sketch fast with `Tab`/`Enter` branching and automatic collision avoidance, drag cards freely anywhere, and drop 6 optical status orbs straight onto cards to turn rough thoughts into an execution board. Run it 100% locally in your browser, self-host a zero-database Go binary in 10 seconds, or wire it up as a visual control plane for coding agents.

[![CI](https://github.com/zongqir/deskflow/actions/workflows/ci.yml/badge.svg)](https://github.com/zongqir/deskflow/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/zongqir/deskflow)](https://github.com/zongqir/deskflow/releases)
[![License: MITNC-1.0](https://img.shields.io/badge/license-MITNC--1.0-red.svg)](LICENSE)
[![Live Demo](https://img.shields.io/badge/demo-try_live-0ea5e9)](https://deskflow.zongqir.com)

> **Try it now with zero sign-up (100% browser-local IndexedDB)**: **[https://deskflow.zongqir.com](https://deskflow.zongqir.com)** — includes interactive starter and real-world showcase boards.

![DeskFlow Live Workflow](docs/assets/demo-workflow.gif)

---

## Real Views: Light, Dark & Mobile Companion

| Light · Product Launch Board | Dark · AI Agent Refactor Board |
| :---: | :---: |
| ![DeskFlow Light Preview](docs/assets/preview.png) | ![DeskFlow Dark Preview](docs/assets/preview-dark.png) |

<p align="center">
  <img src="docs/assets/preview-mobile.png" alt="DeskFlow Mobile Outline and Touch Canvas" width="760" />
</p>

---

## How DeskFlow Compares

| Dimension | XMind / MindNode | Excalidraw / tldraw | Obsidian Canvas | DeskFlow |
| :--- | :--- | :--- | :--- | :--- |
| Idea capture speed | Fast `Tab`/`Enter`, locked to one tree | Freeform, manual alignment drag | Document-centric, light keyboard flow | **`Tab`/`Enter` flow + freeform positioning + auto-avoid** |
| Execution state | Sticker/icon clutter | No native task states | External YAML/plugin forms | **6 orthogonal optical orbs, zero forms or pill badges** |
| AI agent steering | None | No deterministic diff/patch | File-based only | **YAML compile + orb stop-gates + node-level `patch`** |
| Self-hosting | Closed apps / cloud sync | Canvas only / custom backend | Local vault / heavy sync plugins | **Single Go binary, zero DB, live `.md` mirrors, offline PWA** |
| Honest non-goals | Slide decks & presentations | Freehand drawing & multi-user whiteboarding | Full team wiki / relational DB | **Focused on solo / per-user execution — no heavy CRDT team suite** |

---

## Self-Host in 10 Seconds

Zero external database, zero Node.js runtime dependency, low memory footprint (~30–60 MB RAM).

### 1. One-line Docker Run

```bash
docker run -d \
  --name desk-flow \
  -p 4321:4321 \
  -v deskflow_data:/data \
  --restart unless-stopped \
  ghcr.io/zongqir/deskflow:latest
```

Open `http://localhost:4321`. On first boot with an empty volume, DeskFlow opens immediately in single-workspace mode.

### 2. Docker Compose

```bash
curl -fsSLO https://raw.githubusercontent.com/zongqir/deskflow/main/docker-compose.yml
docker compose up -d
```

### 3. Prebuilt Single Binary (Linux / macOS / Windows)

Download the embedded binary archive for your platform from [GitHub Releases](https://github.com/zongqir/deskflow/releases):

```bash
tar -xzf deskflow-v0.6.0-linux-amd64.tar.gz
./desk-flow serve
```

### Enable Login (Recommended for Public Hosting)

No open public sign-up. Adding the first user enables `scrypt` + HMAC authentication automatically via hot-reload:

```bash
docker compose exec desk-flow desk-flow user add alice --label "Main Workspace"
docker compose exec desk-flow desk-flow user list
docker compose exec desk-flow desk-flow user passwd alice
```

The sign-in page keeps a **Try Locally** button so visitors can explore in their own browser without touching `/data`.

Full environment variable reference, Caddy/Nginx/Cloudflare Tunnel reverse proxy configs (including SSE rules for `/api/events`), and backup/upgrade guides live in [`docs/SELF-HOSTING.md`](docs/SELF-HOSTING.md).

---

## Visual Control Plane for AI Agents (`desk-cli`)

Long-running coding agents lose track inside walls of plain-text TODO lists. DeskFlow gives humans a clean spatial map to steer agents visually with optical orbs:

```mermaid
flowchart LR
  A["1. Agent compiles YAML plan"] --> B["2. DeskFlow lays out zero-overlap canvas"]
  B --> C["3. Human drags cards & drops optical orbs"]
  C --> D{"Orb gate check"}
  D -->|"Core / Active"| E["Execute & node-level patch"]
  D -->|"Fuzzy"| F["Pause & clarify with human"]
  D -->|"Waiting"| G["Report external blocker"]
```

### Three-Step Setup

1. **Mint an API Token**: open DeskFlow -> top-left drawer -> **API Tokens** -> create and copy `dfk_...` (or run `desk-flow token add --user alice --label agent`).
2. **Download & authenticate `desk-cli`** (Node.js 22+, single file, zero runtime dependencies):
   ```bash
   curl -fsSL https://github.com/zongqir/deskflow/releases/latest/download/desk-cli.mjs -o desk-cli.mjs
   node desk-cli.mjs auth --token dfk_xxx --url http://localhost:4321
   # Optional: install on PATH (macOS/Linux):
   # mkdir -p ~/.local/bin && mv desk-cli.mjs ~/.local/bin/desk-cli && chmod +x ~/.local/bin/desk-cli
   ```
   From a cloned repo, you can also run `./bin/desk-cli auth ...` directly (integrity hashes are published in `SHA256SUMS.txt` on each Release).
3. **Install the skill**: copy [`skill/SKILL.md`](skill/SKILL.md) (or [`skill/SKILL.zh-CN.md`](skill/SKILL.zh-CN.md)) into your agent's skills directory (for example `~/.claude/skills/desk-flow/SKILL.md`).

---

## Core Highlights

- **6 Optical Orbs (2 Orthogonal Axes)**: combine **Weight** (`Core` / `Dim`) with **Flow** (`Active` / `Fuzzy` / `Blocked` / `Done`) by dropping orbs directly onto cards — zero forms, zero pill clutter.
- **Hybrid Freeform + Auto-Layout**: `Tab` branches right, `Enter` grows balanced siblings with automatic collision avoidance, and `Alt+L` runs symmetric tree layout or ELK layered layout for DAGs and cycles.
- **Two-Level Deep Focus**: press `Space` to dive into any card's sub-canvas (drag sub-cards back to breadcrumbs to lift them out); press `Ctrl+.` to spotlight a card's upstream/downstream causal chain.
- **Light Markdown & Bilingual Deadlines**: supports `#/##/###`, bold, highlight, inline code, links, and clickable checklists in read mode, plus English & Chinese natural date recognition (`tomorrow`, `next fri`, `今天`, `本周五`).
- **Two Modes from One Codebase**: free static browser-local mode (`npm run build:pages`) or full Go self-hosted edition with live SSE sync, `.md` mirrors, snapshots, trash restore, and in-app AI canvas generation.
- **Built-in English & Simplified Chinese**: switches seamlessly via `?lang=`, saved preference, or browser locale across UI, API errors, starter boards, and AI prompts.

---

## Essential Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Double-click blank` | Create a card (start typing immediately) |
| `Tab` / `Enter` | Branch right (child) / add sibling below |
| `Space` | Hold to pan; tap on a selected card to enter sub-canvas |
| `Ctrl/Cmd + K` | Cross-board search, today triage, and commands (`>`) |
| `Ctrl + .` | Toggle causal chain spotlight (`Esc` to exit) |
| `Alt + L` | Auto-arrange canvas or selected cards |
| `Ctrl/Cmd + Z` | Undo / redo |
| `?` | Full shortcuts & gestures reference |

---

## Local Development & Serverless Pages Deploy

```bash
# Local dev (Node.js 22+ & Go 1.25+)
npm ci
npm run dev          # Vite frontend (:5173) + Go API (:4321)
npm run ci           # Full 7-step dual-stack gate
npm run build:single # Standalone single binary with embedded frontend

# Optional: deploy your own zero-backend edition to Cloudflare Pages
npm run build:pages
npx wrangler pages deploy dist-pages --project-name deskflow
```

---

## Documentation & Community

- Self-Hosting Guide: [`docs/SELF-HOSTING.md`](docs/SELF-HOSTING.md)
- Architecture: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) *(zh-CN)*
- Design & Performance Guardrails: [`docs/DESIGN.md`](docs/DESIGN.md) *(zh-CN)*
- Contributing: [`CONTRIBUTING.md`](CONTRIBUTING.md) · Security: [`SECURITY.md`](SECURITY.md)
- Questions & Ideas: [GitHub Discussions](https://github.com/zongqir/deskflow/discussions)
- License: [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE) *(Source-Available)*
