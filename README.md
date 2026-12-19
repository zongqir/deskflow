**English** | [简体中文](README.zh-CN.md)

# DeskFlow

**Lay out the mess in your head.**

A restrained, zero-form spatial scratchpad and lightweight execution canvas: combining a **freeform whiteboard**, **mind-map `Tab`/`Enter` keyboard flow with automatic collision avoidance**, **2×4 orthogonal optical status orbs**, and a **single-binary Go self-hosted backend + AI CLI control plane** on one clean sheet of paper.

👉 **Try it live with zero sign-up (100% browser-local mode, no server required)**: **[https://deskflow.zongqir.com](https://deskflow.zongqir.com)**

![DeskFlow Preview](docs/assets/preview.png)

---

## Why DeskFlow?

- **Mind maps are too rigid**: locked to a single central tree, making multiple independent threads, cross-links, and free spatial grouping awkward.
- **General whiteboards are too heavy**: full of manual box alignment, sprawling diagramming toolbars, and heavyweight team wiki concepts.
- **DeskFlow's sweet spot**: double-click anywhere to write, press `Tab` to branch right, `Enter` to grow a balanced sibling with automatic collision avoidance, and freely reposition or connect cards from any edge. Once things click, drop the bottom **optical orbs** straight onto cards to turn a rough sketch into an actionable plan.

---

## Core Features

- **Zero-Form 2×4 Orthogonal Optical Orbs**: six matte orbs along two orthogonal axes — **Weight** (`Core` / `Dim`) and **Flow** (`Active` / `Fuzzy` / `Blocked` / `Done`). Drag-and-drop onto cards or tap to toggle; weight and flow compose freely with zero pill badges and zero configuration forms on cards.
- **Freeform Canvas + Mind-Map Keyboard Flow**: `Tab` to extend a branch, `Enter` to add a sibling, automatic anti-overlap and hybrid auto-layout (symmetric tree layout + ELK layered layout for multi-parent DAGs and cycles), 6px magnetic snapping, and 4-port obstacle-aware connectors (straight / S-curve / elbow / dashed / manual bend).
- **Two-Level Deep Focus**: press `Space` to dive into a card's own sub-canvas (parent cards show stacked paper depth + micro status radar; drag sub-cards back to the top breadcrumbs to promote them); press `Ctrl+.` to spotlight a card's upstream and downstream causal chain.
- **Light Markdown & Bilingual Natural Deadlines**: supports `#/##/###`, bold, highlight, inline code, strikethrough, links, and clickable checklists right in read mode, plus automatic English & Chinese deadline recognition (`today` / `tomorrow` / `next fri` / `Dec 25` / `今天` / `本周五` / `12月25日`) with overdue highlighting.
- **Built-in English & Simplified Chinese i18n**: auto-detects language via `?lang=` → saved preference → browser locale (`en` / `zh-CN`), with instant switching in the overflow menu, login screen, or command palette (`>`). Go API error messages, first-run starter boards, and AI canvas prompts follow your language automatically.
- **Mobile Companion Outline + Offline PWA**: narrow screens switch seamlessly between a continuous paper outline and a touch canvas, complete with `Cmd/Ctrl + K` cross-board search, today triage, and JSON / Markdown / Retina PNG export.
- **Two Deployment Modes from One Codebase**:
  1. **Serverless Browser-Local Mode** (`npm run build:pages`, deploy free to Cloudflare Pages): zero accounts, zero backend, stored in browser IndexedDB with instant JSON / Markdown / PNG export.
  2. **Single-Binary Go Self-Hosted Full Edition** (Docker / standalone binary): unlocks **real-time multi-device SSE sync**, **live `.md` mirror files**, **isolated multi-user auth (`scrypt` + HMAC)**, **automatic snapshots & trash**, **web AI canvas planning**, and the **`desk-cli` human-in-the-loop control plane**.

---

## Quick Self-Hosting (Docker · 30 Seconds)

The self-hosted edition compiles into a single Go binary + static assets (zero external database, zero Node.js runtime dependency, tiny memory footprint):

```bash
git clone https://github.com/zongqir/deskflow.git
cd deskflow
mkdir -p ./data
docker compose up -d --build
```

Open `http://localhost:4321` and start working (runs as a single local workspace without login until you add users).

### Enable Account Login (Recommended for Public Hosting)

No open public sign-up. Manage users atomically in a `0600` credentials file using the same binary (hot-reloaded automatically):

```bash
docker compose exec desk-flow desk-flow user add alice --label "Main Workspace"
docker compose exec desk-flow desk-flow user list
docker compose exec desk-flow desk-flow user passwd alice
```

The sign-in page includes a built-in **Try Locally** sandbox button — visitor data stays strictly inside their browser without touching your server disk or private boards.

---

## Deploy Your Own Serverless Edition (Cloudflare Pages)

If you only need a browser-local spatial scratchpad without cross-device sync or a backend:

```bash
npm ci
npm run build:pages
npx wrangler pages deploy dist-pages --project-name deskflow
```

---

## Local Development & Verification

Requirements: Node.js 22+, Go 1.25+.

```bash
npm ci
npm run dev       # Vite frontend (:5173) + Go API (:4321)
npm run ci        # Full 7-step dual-stack gate (typecheck / lint / arch / go test -race / vitest / build / smoke)
npm start         # Run production Go single binary (default :4321)
```

---

## Essential Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Double-click blank` | Create a card (start typing immediately when selected) |
| `Tab` / `Enter` | Branch right (child) / add a sibling below |
| `Space` | Hold to pan canvas; tap on a single selected card to open sub-canvas |
| `Ctrl/Cmd + K` | Cross-board search, today triage, and commands (`>`) |
| `Ctrl + .` | Toggle causal chain spotlight (`Esc` to exit) |
| `Alt + L` | Auto-arrange entire canvas or selected cards |
| `Ctrl/Cmd + Z` | Undo / redo |
| `?` | Open the full shortcuts & gestures reference |

---

## AI Collaboration Protocol (`desk-cli`)

Self-hosted mode ships with the deterministic CLI `bin/desk-cli` and companion agent skill ([`skill/SKILL.md`](skill/SKILL.md)): compile a YAML plan into a zero-overlap canvas, let humans drag cards and drop optical orbs to calibrate (`core` focus / `fuzzy` pause to clarify / `waiting` external blocker), then have agents incrementally read human edits via `export --diff` and write back node-level progress via `patch`.

---

## Documentation & License

- Architecture: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- Product Design & Performance Guardrails: [`docs/DESIGN.md`](docs/DESIGN.md)
- License: [MIT License](LICENSE)
