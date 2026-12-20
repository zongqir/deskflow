# Contributing to DeskFlow

Thanks for contributing! DeskFlow stays fast and maintainable through strict module boundaries, cross-language contract fixtures, and automated checks.

## Prerequisites

- Node.js 22+
- Go 1.25+
- Optional: `check-jsonschema` (required in CI for `contracts/*.schema.json` validation)

## Local Setup

```bash
npm ci
npm run dev       # Vite frontend (:5173) + Go backend (:4321)
```

## Before Opening a Pull Request

Run the full 7-step dual-stack gate (matches GitHub Actions):

```bash
npm run ci
```

This runs:
1. `npm run typecheck` (`tsc --noEmit`)
2. `npm run lint` (ESLint + React Hooks)
3. `npm run arch:check` (file-size caps, import boundaries, SW placeholder, JSON schemas)
4. `npm run test:go` (`go vet ./...` + `go test -race -count=1 ./...`)
5. `npm test` (Vitest unit & cross-language contract tests)
6. `npm run build:artifacts` (Vite + Go binary + `desk-cli` bundle)
7. `npm run smoke` (real server + CLI + auth + XSS + anti-cache E2E smoke test)

If your change affects UI, layout, or gestures, also run the targeted real-browser suite:

```bash
node scripts/verify-ui.mjs --list
npm run verify:ui -- --only drawer-auth,i18n
```

## Repository Conventions

- **Design restraint**: read [`docs/DESIGN.md`](docs/DESIGN.md) before changing UI, gestures, or adding persistent controls.
- **Known pitfalls**: check [`docs/PITFALLS.md`](docs/PITFALLS.md) before touching layout, routing, SW caching, or auth storage.
- **Shared contracts**: update `contracts/` and its fixtures whenever board schema, XSS rules, or Markdown output changes so Go and TypeScript stay locked in sync.
- **File caps**: TS/TSX (`shared/`, `src/`, `cli/`) and Go production files stay <= 500 lines; CSS partials stay <= 600 lines.
- **Bilingual UI**: add new user-visible strings to both `shared/i18n/locales/en/` and `shared/i18n/locales/zh/`.
