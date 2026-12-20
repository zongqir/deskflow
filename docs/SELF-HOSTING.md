# Self-Hosting DeskFlow

DeskFlow compiles into a single zero-database Go binary with embedded web assets. It runs comfortably under 30–60 MB of RAM and stores every user's boards as plain JSON + live `.md` mirror files under `/data`.

## 1. Quick Start

### Option A — One-line Docker Run (Fastest)

```bash
docker run -d \
  --name desk-flow \
  -p 4321:4321 \
  -v deskflow_data:/data \
  --restart unless-stopped \
  ghcr.io/zongqir/deskflow:latest
```

Open `http://localhost:4321`. On first boot with an empty `/data` volume, DeskFlow starts cleanly in single-workspace local mode (no login required).

### Option B — Docker Compose (Recommended)

```bash
curl -fsSLO https://raw.githubusercontent.com/zongqir/deskflow/main/docker-compose.yml
docker compose up -d
```

- Uses a named volume (`deskflow_data:/data`) by default to avoid host UID/permission errors.
- If you want host-visible `.md` mirror files, switch to a bind mount owned by UID `1000`:
  ```bash
  mkdir -p ./data && sudo chown 1000:1000 ./data
  # In docker-compose.yml replace `deskflow_data:/data` with `./data:/data`
  ```

### Option C — Prebuilt Single Binary (Zero Docker, Zero Node.js)

Download the archive for your platform (`linux/amd64`, `linux/arm64`, `darwin/amd64`, `darwin/arm64`, `windows/amd64`) plus `SHA256SUMS.txt` from [GitHub Releases](https://github.com/zongqir/deskflow/releases):

```bash
tar -xzf deskflow-v0.6.0-linux-amd64.tar.gz
./desk-flow serve
```

The Release binary embeds the built frontend via `//go:embed`, so no `dist/` directory is required alongside it (set `DESKFLOW_DIST_DIR` only if you want to override embedded assets from disk).

## 2. Enable Account Login (Recommended for Public Hosting)

Public open sign-up is intentionally disabled. Accounts live in a `0600` env file (`/data/desk-flow.env` inside Docker) and hot-reload automatically within 2 seconds:

```bash
# Add first user (auth turns on automatically)
docker compose exec desk-flow desk-flow user add alice --label "Main Workspace"

# Manage accounts
docker compose exec desk-flow desk-flow user list
docker compose exec desk-flow desk-flow user passwd alice
docker compose exec desk-flow desk-flow user rename alice "Personal"
docker compose exec desk-flow desk-flow user rm bob
```

For non-interactive scripts, pipe the password with `--password-stdin`:

```bash
printf 'YourStrongPassword!\n' | docker compose exec -T desk-flow desk-flow user add alice --password-stdin
```

Once at least one user exists, the login screen still exposes a **Try Locally** sandbox button — visitor data stays strictly inside their browser and never touches `/data`.

## 3. API Tokens & `desk-cli`

Create a user-bound Bearer API token (only its SHA-256 digest is stored on disk):

- **From the UI**: top-left drawer -> bottom-left **API Tokens** -> create and copy `dfk_...` (takes effect immediately with zero restart).
- **From CLI**:
  ```bash
  docker compose exec desk-flow desk-flow token add --user alice --label "agent"
  docker compose exec desk-flow desk-flow token list
  docker compose exec desk-flow desk-flow token revoke <tokenId>
  ```

Download and authenticate `desk-cli` with Node.js 22+ (single file, zero runtime dependencies; checksums in `SHA256SUMS.txt`):

```bash
curl -fsSL https://github.com/zongqir/deskflow/releases/latest/download/desk-cli.mjs -o desk-cli.mjs
node desk-cli.mjs auth --token dfk_xxx --url https://desk.example.com
```

See [`skill/SKILL.md`](../skill/SKILL.md) to connect Claude Code, Cursor, Codex, or any CLI-capable agent via `desk-cli` (also available in-repo as `./bin/desk-cli`).

## 4. Environment Variables Reference

| Variable | Default | Description |
| :--- | :--- | :--- |
| `HOST` | `0.0.0.0` | Listen address |
| `PORT` | `4321` | HTTP port |
| `DESKFLOW_DATA_DIR` | `./data` (`/data` in Docker) | Root storage directory for users, boards, `.md` mirrors, snapshots, and trash |
| `DESKFLOW_DIST_DIR` | `./dist` (`/app/dist` in Docker) | Optional on-disk frontend bundle directory (falls back to embedded assets when absent) |
| `DESKFLOW_ENV_FILE` | *(unset)* (`/data/desk-flow.env` in Docker) | Path to `0600` credentials & optional AI env file (hot-reloaded every 2s) |
| `DESKFLOW_ENV_STRICT` | `0` | Set to `1` to fail startup if `DESKFLOW_ENV_FILE` does not exist (corrupt/directory env files always fail closed) |
| `DESKFLOW_NO_SYSTEMCTL` | *(unset)* (`1` in Docker) | Skip `systemctl --user restart` after `desk-flow user/token` updates |
| `AUTH_USERS` | *(unset)* | Comma-separated `id\|label\|scryptHash` entries (managed automatically by `desk-flow user`) |
| `AUTH_PASSWORD` | *(unset)* | Legacy single-user password hash fallback when `AUTH_USERS` is empty |
| `AUTH_SECRET` | *(ephemeral if unset)* | HMAC-SHA256 signing key (`>= 16` chars, auto-generated into `DESKFLOW_ENV_FILE`) |
| `AUTH_SESSION_DAYS` | `30` | Session cookie TTL in days |
| `AUTH_API_TOKENS` | *(unset)* | Managed SHA-256 hashed Bearer tokens (`desk-flow token`) |
| `AUTH_TRUST_CF_HEADER` | `true` | Set to `0` / `false` / `off` to ignore `CF-Connecting-IP` when not behind Cloudflare |
| `AUTH_TRUSTED_PROXIES` | *(unset)* | Comma-separated trusted proxy CIDRs for client IP resolution |
| `AI_API_BASE` | *(unset)* | OpenAI-compatible base URL (e.g., `https://api.openai.com/v1` or Gemini OpenAI endpoint) |
| `AI_API_KEY` | *(unset)* | API key for in-app AI canvas generation |
| `AI_MODEL` | *(unset)* | Primary model name (e.g., `gemini-3-flash-preview` or `gpt-4o-mini`) |
| `AI_FALLBACK_API_BASE` | *(unset)* | Optional fallback OpenAI-compatible base URL |
| `AI_FALLBACK_API_KEY` | *(unset)* | Optional fallback API key |
| `AI_FALLBACK_MODEL` | *(unset)* | Optional fallback model name |
| `AI_PROXY` | *(unset)* | Optional outbound HTTP/SOCKS proxy URL for AI requests |
| `AI_TIMEOUT_SECONDS` | *(built-in)* | Per-request timeout for AI generation |
| `AI_DAILY_LIMIT` | *(built-in)* | Daily AI canvas generation cap per user |
| `AI_ALLOWED_USERS` | *(all users)* | Comma-separated user IDs allowed to invoke in-app AI generation |

## 5. Reverse Proxy Recipes

DeskFlow uses strict same-origin CSRF checks and sets `Secure` session cookies whenever it sees HTTPS (via `X-Forwarded-Proto: https`). Real-time multi-device sync uses Server-Sent Events at `/api/events`, so disable response buffering on that path.

### Caddy

```caddyfile
desk.example.com {
    reverse_proxy 127.0.0.1:4321 {
        flush_interval -1
    }
}
```

### Nginx

```nginx
server {
    listen 443 ssl http2;
    server_name desk.example.com;

    # ssl_certificate / ssl_certificate_key ...

    location /api/events {
        proxy_pass http://127.0.0.1:4321;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 24h;
    }

    location / {
        proxy_pass http://127.0.0.1:4321;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

### Cloudflare Tunnel

Point your tunnel ingress rule straight at `http://127.0.0.1:4321`. Cloudflare passes `CF-Connecting-IP` and `X-Forwarded-Proto: https` automatically; keep `index.html`, `manifest.webmanifest`, and `sw.js` honoring DeskFlow's `CDN-Cache-Control: no-store` response headers (do not force "Cache Everything" on `/`).

## 6. Backups, Restore & Upgrades

- **Workspace ZIP backup**: click **Export Workspace ZIP** in the board drawer or run `desk-cli backup --out deskflow-backup.zip`. Restore anytime via UI import or `desk-cli import deskflow-backup.zip`.
- **Disk-level backup**: back up the `/data` volume (contains `users/<id>/boards/*.{json,md}`, snapshots, trash, and `desk-flow.env`).
- **Upgrading with Docker Compose**:
  ```bash
  docker compose pull && docker compose up -d
  ```
