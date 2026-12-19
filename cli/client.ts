import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import type { Board } from "../shared/types.js";
import type {
  AuthMeResponse,
  BoardMetaResponse,
  BoardMutationResponse,
  BoardPatchOp,
  BoardPatchResponse,
  CreateFromPlanResponse,
  DiagnosticsResponse,
  ImportWorkspaceZipResponse,
  ListBoardSnapshotsResponse,
  ListBoardsResponse,
  ListTrashResponse,
  SearchResponse,
  TransferCardsRequest,
  TransferCardsResponse,
  WorkspaceTriageResponse,
} from "../shared/contracts.js";
import type { AIPlan } from "../shared/aiPlan.js";
import type { SemanticSnapshot } from "../src/domain/aiDiff.js";

export interface CliConfig {
  baseUrl: string;
  publicUrl: string;
  token: string;
  configPath: string;
  snapshotDir: string;
}

function parseEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const out: Record<string, string> = {};
  const raw = fs.readFileSync(filePath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (
      val.length >= 2 &&
      ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function resolveEffectiveHome(): { primary: string; fallback: string } {
  const envHome = os.homedir();
  let passwdHome = envHome;
  try {
    passwdHome = os.userInfo().homedir || envHome;
  } catch {
    // ignore if passwd lookup unavailable
  }
  // When running inside isolated ~/.antigravity-profiles/accountN, share the physical user home for config & Diff snapshots
  if (envHome !== passwdHome && envHome.includes(".antigravity-profiles")) {
    return { primary: passwdHome, fallback: envHome };
  }
  return { primary: envHome, fallback: passwdHome };
}

export function loadCliConfig(override?: {
  url?: string;
  publicUrl?: string;
  token?: string;
  config?: string;
}): CliConfig {
  const { primary, fallback } = resolveEffectiveHome();
  const candidates = [
    path.join(primary, ".config/desk-cli/config.env"),
    path.join(fallback, ".config/desk-cli/config.env"),
    path.join(primary, ".config/deskflow-cli/config.env"),
    path.join(fallback, ".config/deskflow-cli/config.env"),
  ];
  const existingPath = candidates.find((p) => fs.existsSync(p));
  const configPath = override?.config || process.env.DESKFLOW_CONFIG || existingPath || candidates[0];
  const fileEnv = parseEnvFile(configPath);
  const baseUrl = (
    override?.url ||
    process.env.DESKFLOW_URL ||
    fileEnv.DESKFLOW_URL ||
    "http://127.0.0.1:4321"
  ).replace(/\/+$/, "");
  const publicUrl = (
    override?.publicUrl ||
    process.env.DESKFLOW_PUBLIC_URL ||
    fileEnv.DESKFLOW_PUBLIC_URL ||
    "http://127.0.0.1:4321"
  ).replace(/\/+$/, "");
  const token = override?.token || process.env.DESKFLOW_TOKEN || fileEnv.DESKFLOW_TOKEN || "";
  const snapshotDir =
    process.env.DESKFLOW_SNAPSHOT_DIR || path.join(primary, ".cache/desk-cli/snapshots");
  return { baseUrl, publicUrl, token, configPath, snapshotDir };
}

export function saveCliConfig(cfg: Pick<CliConfig, "configPath" | "baseUrl" | "publicUrl" | "token">): void {
  fs.mkdirSync(path.dirname(cfg.configPath), { recursive: true, mode: 0o700 });
  const content = [
    `DESKFLOW_URL=${cfg.baseUrl}`,
    `DESKFLOW_PUBLIC_URL=${cfg.publicUrl}`,
    `DESKFLOW_TOKEN=${cfg.token}`,
    "",
  ].join("\n");
  const tmp = `${cfg.configPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, cfg.configPath);
}

export class CliHttpError extends Error {
  readonly status: number;
  readonly payload: unknown;
  constructor(status: number, message: string, payload?: unknown) {
    super(message);
    this.status = status;
    this.payload = payload;
  }
}

function assertSafeUrl(raw: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid ${label}: ${raw}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported ${label} protocol: ${parsed.protocol}`);
  }
  return raw.replace(/\/+$/, "");
}

function assertSafeToken(token: string): void {
  if (/[\r\n\0]/.test(token)) {
    throw new Error("Invalid API token: contains control characters");
  }
}

export function buildApiTargetUrl(baseUrl: string, reqPath: string): URL {
  const base = new URL(assertSafeUrl(baseUrl, "DESKFLOW_URL"));
  const basePath = base.pathname.replace(/\/+$/, "");
  const cleanRel = reqPath.startsWith("/") ? reqPath : `/${reqPath}`;
  return new URL(`${basePath}${cleanRel}`, `${base.origin}/`);
}

function isTransientNetworkError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return code === "ECONNRESET" || code === "ETIMEDOUT" || code === "EAI_AGAIN";
}

function requestRaw(
  cfg: CliConfig,
  method: string,
  reqPath: string,
  opts: { body?: Buffer; contentType?: string; accept?: string; timeoutMs?: number } = {}
): Promise<{ status: number; buffer: Buffer }> {
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const target = buildApiTargetUrl(cfg.baseUrl, reqPath);
  if (cfg.token) assertSafeToken(cfg.token);

  const attempt = (retriesLeft: number): Promise<{ status: number; buffer: Buffer }> =>
    new Promise((resolve, reject) => {
      const isHttps = target.protocol === "https:";
      const headers: Record<string, string> = { Accept: opts.accept ?? "application/json" };
      if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;
      if (opts.body !== undefined) {
        if (opts.contentType) headers["Content-Type"] = opts.contentType;
        headers["Content-Length"] = String(opts.body.byteLength);
      }

      const req = (isHttps ? https : http).request(
        {
          protocol: target.protocol,
          hostname: target.hostname,
          port: target.port || (isHttps ? 443 : 80),
          path: `${target.pathname}${target.search}`,
          method,
          headers,
          timeout: timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => {
            const status = res.statusCode ?? 0;
            const buffer = Buffer.concat(chunks);
            if (
              retriesLeft > 0 &&
              (method === "GET" || method === "HEAD") &&
              (status === 502 || status === 503 || status === 504)
            ) {
              setTimeout(() => {
                attempt(retriesLeft - 1).then(resolve, reject);
              }, 250);
              return;
            }
            resolve({ status, buffer });
          });
        }
      );
      req.on("timeout", () => {
        req.destroy(new Error(`Request timeout after ${timeoutMs}ms: ${method} ${reqPath}`));
      });
      req.on("error", (err) => {
        if (retriesLeft > 0 && (method === "GET" || method === "HEAD") && isTransientNetworkError(err)) {
          setTimeout(() => {
            attempt(retriesLeft - 1).then(resolve, reject);
          }, 250);
          return;
        }
        reject(err);
      });
      if (opts.body !== undefined) req.write(opts.body);
      req.end();
    });

  return attempt(method === "GET" || method === "HEAD" ? 1 : 0);
}

function parseJsonResponse<T>(status: number, buffer: Buffer): T {
  const text = buffer.toString("utf8");
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  if (status < 200 || status >= 300) {
    const msg =
      parsed && typeof parsed === "object" && "error" in parsed
        ? String((parsed as { error: unknown }).error)
        : `HTTP ${status}: ${text.slice(0, 240)}`;
    throw new CliHttpError(status, msg, parsed);
  }
  return parsed as T;
}

async function requestBuffer(
  cfg: CliConfig,
  method: string,
  reqPath: string,
  timeoutMs = 30_000
): Promise<Buffer> {
  const { status, buffer } = await requestRaw(cfg, method, reqPath, { accept: "*/*", timeoutMs });
  if (status < 200 || status >= 300) {
    throw new CliHttpError(status, `HTTP ${status}: ${buffer.toString("utf8", 0, 240)}`);
  }
  return buffer;
}

/** Direct node:http/https JSON request preserving base URL subpath and bypassing env proxies. */
async function requestJson<T>(
  cfg: CliConfig,
  method: string,
  reqPath: string,
  body?: unknown,
  timeoutMs = 15_000
): Promise<T> {
  const data = body !== undefined ? Buffer.from(JSON.stringify(body), "utf8") : undefined;
  const { status, buffer } = await requestRaw(cfg, method, reqPath, {
    body: data,
    contentType: data !== undefined ? "application/json; charset=utf-8" : undefined,
    timeoutMs,
  });
  return parseJsonResponse<T>(status, buffer);
}

async function requestUploadJson<T>(
  cfg: CliConfig,
  reqPath: string,
  contentType: string,
  payload: Buffer,
  timeoutMs = 60_000
): Promise<T> {
  const { status, buffer } = await requestRaw(cfg, "POST", reqPath, {
    body: payload,
    contentType,
    timeoutMs,
  });
  return parseJsonResponse<T>(status, buffer);
}

export class DeskFlowClient {
  readonly cfg: CliConfig;
  constructor(cfg: CliConfig) {
    this.cfg = cfg;
  }

  authMe(): Promise<AuthMeResponse> {
    return requestJson(this.cfg, "GET", "/api/auth/me");
  }

  listBoards(): Promise<ListBoardsResponse> {
    return requestJson(this.cfg, "GET", "/api/boards");
  }

  getBoard(id: string): Promise<Board> {
    return requestJson(this.cfg, "GET", `/api/boards/${encodeURIComponent(id)}`);
  }

  getBoardMeta(id: string): Promise<BoardMetaResponse> {
    return requestJson(this.cfg, "GET", `/api/boards/${encodeURIComponent(id)}/meta`);
  }

  createFromPlan(plan: AIPlan, activate = false): Promise<CreateFromPlanResponse> {
    return requestJson(this.cfg, "POST", "/api/boards/from-plan", { plan, activate });
  }

  patchBoardOps(
    id: string,
    ops: BoardPatchOp[],
    expectedRev?: number
  ): Promise<BoardPatchResponse> {
    return requestJson(this.cfg, "PATCH", `/api/boards/${encodeURIComponent(id)}/ops`, {
      ...(expectedRev !== undefined ? { expectedRev } : {}),
      ops,
    });
  }

  triage(): Promise<WorkspaceTriageResponse> {
    return requestJson(this.cfg, "GET", "/api/triage");
  }

  listSnapshots(id: string): Promise<ListBoardSnapshotsResponse> {
    return requestJson(this.cfg, "GET", `/api/boards/${encodeURIComponent(id)}/snapshots`);
  }

  restoreSnapshot(id: string, snapId: string): Promise<BoardMutationResponse> {
    return requestJson(
      this.cfg,
      "POST",
      `/api/boards/${encodeURIComponent(id)}/snapshots/${encodeURIComponent(snapId)}/restore`,
      {}
    );
  }

  listTrash(): Promise<ListTrashResponse> {
    return requestJson(this.cfg, "GET", "/api/trash");
  }

  restoreTrash(trashId: string): Promise<BoardMutationResponse> {
    return requestJson(this.cfg, "POST", `/api/trash/${encodeURIComponent(trashId)}/restore`, {});
  }

  duplicateBoard(id: string, asTemplate = false): Promise<BoardMutationResponse> {
    return requestJson(this.cfg, "POST", `/api/boards/${encodeURIComponent(id)}/duplicate`, {
      ...(asTemplate ? { asTemplate: true } : {}),
    });
  }

  importBoard(board: Partial<Board>): Promise<BoardMutationResponse> {
    return requestJson(this.cfg, "POST", "/api/boards/import", board);
  }

  importWorkspaceZip(rawZip: Buffer): Promise<ImportWorkspaceZipResponse> {
    return requestUploadJson(this.cfg, "/api/boards/import-zip", "application/zip", rawZip);
  }

  exportWorkspaceZip(): Promise<Buffer> {
    return requestBuffer(this.cfg, "GET", "/api/export.zip");
  }

  search(query: string): Promise<SearchResponse> {
    return requestJson(this.cfg, "GET", `/api/search?q=${encodeURIComponent(query)}`);
  }

  transferCards(srcBoardId: string, payload: TransferCardsRequest): Promise<TransferCardsResponse> {
    return requestJson(
      this.cfg,
      "POST",
      `/api/boards/${encodeURIComponent(srcBoardId)}/transfer`,
      payload
    );
  }

  diagnostics(): Promise<DiagnosticsResponse> {
    return requestJson(this.cfg, "GET", "/api/diagnostics");
  }

  boardUrl(id: string): string {
    return `${this.cfg.publicUrl}/?board=${encodeURIComponent(id)}`;
  }

  snapshotPath(boardId: string): string {
    const safe = boardId.replace(/[^a-zA-Z0-9_-]/g, "_");
    return path.join(this.cfg.snapshotDir, `${safe}.json`);
  }

  loadSnapshot(boardId: string): SemanticSnapshot | null {
    const p = this.snapshotPath(boardId);
    if (!fs.existsSync(p)) return null;
    try {
      return JSON.parse(fs.readFileSync(p, "utf8")) as SemanticSnapshot;
    } catch {
      return null;
    }
  }

  saveSnapshot(snap: SemanticSnapshot): void {
    fs.mkdirSync(this.cfg.snapshotDir, { recursive: true, mode: 0o700 });
    const p = this.snapshotPath(snap.boardId);
    const tmp = `${p}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(snap, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, p);
  }
}
