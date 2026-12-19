import type { Board, SaveBoardPayload } from "../../shared/types.js";
import { getLocale, t } from "../../shared/i18n/index.js";
import { isDemoMode } from "./demoState.js";

const loadDemoApi = () => import("./demoSandbox.js").then((m) => m.demoApi);
import type {
  AddBoardSourceResponse,
  AIJobResponse,
  AIStartJobRequest,
  AIStatusResponse,
  ApiTokenInfo,
  AuthMeResponse,
  AuthUserInfo,
  BoardMetaResponse,
  BoardMutationResponse,
  BoardRelationsResponse,
  BoardSnapshotMeta,
  BoardSourceRecord,
  BoardSourcesResponse,
  BootstrapResponse,
  ConflictPayload,
  CreateBoardSourceRequest,
  CreateTokenResponse,
  ImportWorkspaceZipResponse,
  ListBoardSnapshotsResponse,
  ListBoardsResponse,
  ListTokensResponse,
  ListTrashResponse,
  LoginResponse,
  OkResponse,
  QuickDoneResponse,
  ReorderBoardsResponse,
  SearchResponse,
  TransferCardsRequest,
  TransferCardsResponse,
  TrashBoardItem,
  WorkspaceTriageResponse,
} from "../../shared/contracts.js";

export type {
  AIJobResponse,
  AIStartJobRequest,
  AIStatusResponse,
  ApiTokenInfo,
  AuthUserInfo,
  BoardSnapshotMeta,
  BoardSourceRecord,
  BootstrapResponse,
  ConflictPayload,
  CreateBoardSourceRequest,
  TrashBoardItem,
};

export class ApiError extends Error {
  readonly status: number;
  readonly data?: ConflictPayload;
  constructor(status: number, message: string, data?: ConflictPayload) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

async function reqJson<T>(url: string, init?: RequestInit & { timeoutMs?: number }): Promise<T> {
  const { timeoutMs, ...fetchInit } = init ?? {};
  const controller = timeoutMs ? new AbortController() : null;
  const timer =
    controller && timeoutMs ? window.setTimeout(() => controller.abort(), timeoutMs) : null;
  let res: Response;
  try {
    res = await fetch(url, {
      credentials: "same-origin",
      ...fetchInit,
      signal: controller?.signal ?? fetchInit.signal,
      headers: {
        "Content-Type": "application/json",
        "X-DeskFlow-Locale": getLocale(),
        ...(fetchInit.headers ?? {}),
      },
    });
  } finally {
    if (timer !== null) window.clearTimeout(timer);
  }
  if (!res.ok) {
    let msg = res.statusText || `HTTP ${res.status}`;
    let data: ConflictPayload | undefined;
    try {
      const parsed = (await res.json()) as ConflictPayload;
      data = parsed;
      if (parsed.error) msg = parsed.error;
    } catch {
      const text = await res.text().catch(() => "");
      if (text) msg = text;
    }
    throw new ApiError(res.status, msg, data);
  }
  return (await res.json()) as T;
}

export const api = {
  bootstrap(opts?: {
    board?: string | null;
    knownBoardId?: string | null;
    knownRev?: number | null;
    timeoutMs?: number;
  }): Promise<BootstrapResponse> {
    if (isDemoMode()) return loadDemoApi().then((d) => d.bootstrap(opts));
    const qs = new URLSearchParams();
    if (opts?.board) qs.set("board", opts.board);
    if (opts?.knownBoardId) qs.set("knownBoardId", opts.knownBoardId);
    if (typeof opts?.knownRev === "number" && opts.knownRev > 0) qs.set("knownRev", String(opts.knownRev));
    const q = qs.toString();
    return reqJson(q ? `/api/bootstrap?${q}` : "/api/bootstrap", { timeoutMs: opts?.timeoutMs ?? 6000 });
  },
  authMe(timeoutMs = 5000): Promise<AuthMeResponse> {
    if (isDemoMode()) return loadDemoApi().then((d) => d.authMe());
    return reqJson("/api/auth/me", { timeoutMs });
  },
  authLogin(username: string, password: string): Promise<LoginResponse> {
    return reqJson("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    });
  },
  authLogout(): Promise<OkResponse> {
    if (isDemoMode()) return loadDemoApi().then((d) => d.authLogout());
    return reqJson("/api/auth/logout", {
      method: "POST",
      body: "{}",
    });
  },
  listTokens(): Promise<ListTokensResponse> {
    if (isDemoMode()) return Promise.reject(new ApiError(403, t("api.demoNoTokens")));
    return reqJson("/api/auth/tokens");
  },
  createToken(label?: string): Promise<CreateTokenResponse> {
    if (isDemoMode()) return Promise.reject(new ApiError(403, t("api.demoNoTokens")));
    return reqJson("/api/auth/tokens", {
      method: "POST",
      body: JSON.stringify({ label: label ?? "" }),
    });
  },
  revokeToken(id: string): Promise<OkResponse> {
    if (isDemoMode()) return Promise.reject(new ApiError(403, t("api.demoNoTokens")));
    return reqJson(`/api/auth/tokens/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },
  listBoards(): Promise<ListBoardsResponse> {
    if (isDemoMode()) return loadDemoApi().then((d) => d.listBoards());
    return reqJson("/api/boards");
  },
  getBoard(id: string): Promise<Board> {
    if (isDemoMode()) return loadDemoApi().then((d) => d.getBoard(id));
    return reqJson(`/api/boards/${encodeURIComponent(id)}`);
  },
  getBoardMeta(id: string, timeoutMs = 4000): Promise<BoardMetaResponse> {
    if (isDemoMode()) return loadDemoApi().then((d) => d.getBoardMeta(id));
    return reqJson(`/api/boards/${encodeURIComponent(id)}/meta`, { timeoutMs });
  },
  createBoard(name?: string): Promise<BoardMutationResponse> {
    if (isDemoMode()) return loadDemoApi().then((d) => d.createBoard(name));
    return reqJson("/api/boards", {
      method: "POST",
      body: JSON.stringify({ name }),
    });
  },
  saveBoard(
    id: string,
    payload: SaveBoardPayload,
    opts?: { keepalive?: boolean }
  ): Promise<BoardMutationResponse> {
    if (isDemoMode()) return loadDemoApi().then((d) => d.saveBoard(id, payload));
    return reqJson(`/api/boards/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
      keepalive: opts?.keepalive,
    });
  },
  setActiveBoard(id: string): Promise<OkResponse> {
    if (isDemoMode()) return loadDemoApi().then((d) => d.setActiveBoard(id));
    return reqJson("/api/active", {
      method: "PUT",
      body: JSON.stringify({ id }),
    });
  },
  deleteBoard(id: string): Promise<OkResponse> {
    if (isDemoMode()) return loadDemoApi().then((d) => d.deleteBoard(id));
    return reqJson(`/api/boards/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },
  getBoardRelations(id: string): Promise<BoardRelationsResponse> {
    if (isDemoMode()) return loadDemoApi().then((d) => d.getBoardRelations(id));
    return reqJson(`/api/boards/${encodeURIComponent(id)}/relations`);
  },
  search(query = ""): Promise<SearchResponse> {
    if (isDemoMode()) return loadDemoApi().then((d) => d.search(query));
    return reqJson(`/api/search?q=${encodeURIComponent(query)}`);
  },
  triage(): Promise<WorkspaceTriageResponse> {
    if (isDemoMode()) return loadDemoApi().then((d) => d.triage());
    return reqJson("/api/triage");
  },
  quickToggleDone(
    boardId: string,
    path: string[],
    nodeId: string,
    opts?: { done?: boolean; expectedRev?: number }
  ): Promise<QuickDoneResponse> {
    if (isDemoMode()) return loadDemoApi().then((d) => d.quickToggleDone(boardId, path, nodeId, opts));
    return reqJson(`/api/boards/${encodeURIComponent(boardId)}/quick-done`, {
      method: "POST",
      body: JSON.stringify({
        path,
        nodeId,
        ...(opts?.done !== undefined ? { done: opts.done } : {}),
        ...(opts?.expectedRev !== undefined ? { expectedRev: opts.expectedRev } : {}),
      }),
    });
  },
  aiStatus(timeoutMs = 4000): Promise<AIStatusResponse> {
    if (isDemoMode()) return loadDemoApi().then((d) => d.aiStatus());
    return reqJson("/api/ai/status", { timeoutMs });
  },
  startAiJob(payload: AIStartJobRequest): Promise<AIJobResponse> {
    if (isDemoMode()) return Promise.reject(new ApiError(403, "Unavailable in demo mode"));
    return reqJson("/api/ai/jobs", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  getAiJob(id: string, timeoutMs = 5000): Promise<AIJobResponse> {
    if (isDemoMode()) return Promise.reject(new ApiError(403, "Unavailable in demo mode"));
    return reqJson(`/api/ai/jobs/${encodeURIComponent(id)}`, { timeoutMs });
  },
  cancelAiJob(id: string): Promise<OkResponse> {
    if (isDemoMode()) return Promise.reject(new ApiError(403, "Unavailable in demo mode"));
    return reqJson(`/api/ai/jobs/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },
  ackAiJob(id: string): Promise<OkResponse> {
    if (isDemoMode()) return Promise.reject(new ApiError(403, "Unavailable in demo mode"));
    return reqJson(`/api/ai/jobs/${encodeURIComponent(id)}/ack`, {
      method: "POST",
    });
  },
  listBoardSources(boardId: string): Promise<BoardSourcesResponse> {
    if (isDemoMode()) return Promise.reject(new ApiError(403, "Unavailable in demo mode"));
    return reqJson(`/api/boards/${encodeURIComponent(boardId)}/sources`);
  },
  addBoardSource(boardId: string, payload: CreateBoardSourceRequest): Promise<AddBoardSourceResponse> {
    if (isDemoMode()) return Promise.reject(new ApiError(403, "Unavailable in demo mode"));
    return reqJson(`/api/boards/${encodeURIComponent(boardId)}/sources`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  deleteBoardSource(boardId: string, sourceId: string): Promise<BoardSourcesResponse> {
    if (isDemoMode()) return Promise.reject(new ApiError(403, "Unavailable in demo mode"));
    return reqJson(
      `/api/boards/${encodeURIComponent(boardId)}/sources/${encodeURIComponent(sourceId)}`,
      { method: "DELETE" }
    );
  },
  listBoardSnapshots(boardId: string): Promise<ListBoardSnapshotsResponse> {
    if (isDemoMode()) return Promise.reject(new ApiError(403, "Unavailable in demo mode"));
    return reqJson(`/api/boards/${encodeURIComponent(boardId)}/snapshots`);
  },
  getBoardSnapshot(boardId: string, snapId: string): Promise<{ board: Board }> {
    if (isDemoMode()) return Promise.reject(new ApiError(403, "Unavailable in demo mode"));
    return reqJson(
      `/api/boards/${encodeURIComponent(boardId)}/snapshots/${encodeURIComponent(snapId)}`
    );
  },
  restoreBoardSnapshot(boardId: string, snapId: string): Promise<BoardMutationResponse> {
    if (isDemoMode()) return Promise.reject(new ApiError(403, "Unavailable in demo mode"));
    return reqJson(
      `/api/boards/${encodeURIComponent(boardId)}/snapshots/${encodeURIComponent(snapId)}/restore`,
      { method: "POST", body: "{}" }
    );
  },
  listTrash(): Promise<ListTrashResponse> {
    if (isDemoMode()) return Promise.reject(new ApiError(403, "Unavailable in demo mode"));
    return reqJson("/api/trash");
  },
  restoreTrash(trashId: string): Promise<BoardMutationResponse> {
    if (isDemoMode()) return Promise.reject(new ApiError(403, "Unavailable in demo mode"));
    return reqJson(`/api/trash/${encodeURIComponent(trashId)}/restore`, {
      method: "POST",
      body: "{}",
    });
  },
  reorderBoards(order: string[]): Promise<ReorderBoardsResponse> {
    if (isDemoMode()) return loadDemoApi().then((d) => d.reorderBoards(order));
    return reqJson("/api/boards/order", {
      method: "PUT",
      body: JSON.stringify({ order }),
    });
  },
  duplicateBoard(id: string, opts?: { asTemplate?: boolean }): Promise<BoardMutationResponse> {
    if (isDemoMode()) return loadDemoApi().then((d) => d.duplicateBoard(id, opts));
    return reqJson(`/api/boards/${encodeURIComponent(id)}/duplicate`, {
      method: "POST",
      body: JSON.stringify(opts?.asTemplate ? { asTemplate: true } : {}),
    });
  },
  transferCards(
    boardId: string,
    payload: TransferCardsRequest
  ): Promise<TransferCardsResponse> {
    if (isDemoMode()) return Promise.reject(new ApiError(403, t("api.demoNoTransfer")));
    return reqJson(`/api/boards/${encodeURIComponent(boardId)}/transfer`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  importBoard(board: Partial<Board>): Promise<BoardMutationResponse> {
    if (isDemoMode()) return loadDemoApi().then((d) => d.importBoard(board));
    return reqJson("/api/boards/import", {
      method: "POST",
      body: JSON.stringify(board),
    });
  },
  async importWorkspaceZip(file: Blob): Promise<ImportWorkspaceZipResponse> {
    if (isDemoMode()) throw new ApiError(403, "Unavailable in demo mode");
    const res = await fetch("/api/boards/import-zip", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/zip",
        "X-DeskFlow-Locale": getLocale(),
      },
      body: file,
    });
    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        // non-json error body
      }
    }
    if (!res.ok) {
      throw new ApiError(res.status, String(parsed.error || t("api.importZipFailed", { status: res.status })));
    }
    return parsed as unknown as ImportWorkspaceZipResponse;
  },
  async exportWorkspaceZip(): Promise<Blob> {
    if (isDemoMode()) throw new ApiError(403, "Unavailable in demo mode");
    const res = await fetch("/api/export.zip", {
      credentials: "same-origin",
      headers: { "X-DeskFlow-Locale": getLocale() },
    });
    if (!res.ok) {
      throw new ApiError(res.status, t("api.exportZipFailed", { status: res.status }));
    }
    return res.blob();
  },
};
