import { createStarterBoard } from "../../shared/starterBoard.js";
import { getLocale, t, type Locale } from "../../shared/i18n/index.js";
import type {
  AuthMeResponse,
  AIStatusResponse,
  BoardMetaResponse,
  BoardMutationResponse,
  BoardRelationsResponse,
  BoardSourcesResponse,
  BootstrapResponse,
  ListBoardSnapshotsResponse,
  ListBoardsResponse,
  ListTokensResponse,
  ListTrashResponse,
  OkResponse,
  QuickDoneResponse,
  ReorderBoardsResponse,
  SearchResponse,
  WorkspaceTriageItem,
  WorkspaceTriageResponse,
} from "../../shared/contracts.js";
import type { Board, BoardSummary, CanvasLayer, SaveBoardPayload } from "../../shared/types.js";
import { buildWorkspaceExecutionPlan, type ExecutionItem } from "../domain/boardExecution.js";
import { cloneBoard, computeLocalBoardSummary, updateLayerAtPath } from "../domain/index.js";
import { buildOfflineBoardRelations } from "../domain/portalModel.js";
import { searchBoardsList } from "../domain/offlineSearch.js";
import { DEMO_USER, enterDemoMode, exitDemoMode, getDemoUser, hasDemoQueryParam, isDemoMode } from "./demoState.js";
import {
  ensureHydratedDemoState,
  loadDemoState,
  persistDemoState,
  resetDemoStorage,
  syncUntouchedDemoStarterLocale,
  type DemoWorkspaceState,
} from "./demoStorage.js";

export { DEMO_USER, enterDemoMode, exitDemoMode, getDemoUser, hasDemoQueryParam, isDemoMode };

export function refreshDemoStarterForLocale(
  locale: Locale = getLocale()
): { board: Board; summary: BoardSummary; boards: BoardSummary[] } | null {
  const synced = syncUntouchedDemoStarterLocale(locale);
  if (!synced) return null;
  const starter = cloneBoard(synced.boards[synced.activeBoardId]);
  const summary = computeLocalBoardSummary(starter);
  return { board: starter, summary, boards: [summary] };
}

export function resetDemoSandbox(): { board: Board; summary: BoardSummary; boards: BoardSummary[] } {
  const fresh = resetDemoStorage();
  const starter = cloneBoard(fresh.boards[fresh.activeBoardId]);
  const summary = computeLocalBoardSummary(starter);
  return { board: starter, summary, boards: [summary] };
}

function orderedBoards(state: DemoWorkspaceState): Board[] {
  const seen = new Set<string>();
  const list: Board[] = [];
  for (const id of state.order) {
    const b = state.boards[id];
    if (b && !seen.has(id)) {
      seen.add(id);
      list.push(b);
    }
  }
  for (const id of Object.keys(state.boards)) {
    if (!seen.has(id)) list.push(state.boards[id]);
  }
  return list;
}

function orderedSummaries(state: DemoWorkspaceState): BoardSummary[] {
  return orderedBoards(state).map((b) => computeLocalBoardSummary(b));
}

function stripTemplateLayer(layer: CanvasLayer): void {
  for (const n of layer.nodes) {
    n.done = false;
    n.flow = "none";
    delete n.deadline;
    n.html = n.html.replace(/data-checked="true"/g, 'data-checked="false"');
    if (n.children) stripTemplateLayer(n.children);
  }
}

function toTriageItem(item: ExecutionItem): WorkspaceTriageItem {
  return {
    boardId: item.boardId,
    boardName: item.boardName,
    nodeId: item.nodeId,
    path: item.path,
    trail: item.trail,
    title: item.title,
    bucket: item.bucket,
    weight: item.weight,
    flow: item.flow,
    deadline: item.deadline,
    deadlineDiffDays: item.deadlineDiffDays,
    blockedDownstream: item.blockedDownstream,
    isBottleneck: item.isBottleneck,
    blockerTitles: item.blockerTitles,
    blockedByAncestor: item.blockedByAncestor,
    inDependencyFlow: item.inDependencyFlow,
    activeSubCount: item.activeSubCount,
  };
}

function newDemoBoardId(): string {
  return `demo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export const demoApi = {
  async bootstrap(opts?: { board?: string | null }): Promise<BootstrapResponse> {
    const state = await ensureHydratedDemoState();
    const targetId = opts?.board && state.boards[opts.board] ? opts.board : state.activeBoardId;
    const active = cloneBoard(state.boards[targetId] ?? orderedBoards(state)[0]);
    return {
      authEnabled: true,
      authenticated: true,
      user: getDemoUser(),
      activeBoardId: state.activeBoardId,
      boards: orderedSummaries(state),
      boardId: active.id,
      board: active,
      boardUnchanged: false,
      sources: [],
      aiStatus: { enabled: false, dailyLimit: 0, remaining: 0 },
    };
  },

  async authMe(): Promise<AuthMeResponse> {
    return { authEnabled: true, authenticated: true, user: getDemoUser() };
  },

  async authLogout(): Promise<OkResponse> {
    exitDemoMode();
    return { ok: true };
  },

  async listTokens(): Promise<ListTokensResponse> {
    return { tokens: [] };
  },

  async listBoards(): Promise<ListBoardsResponse> {
    const state = loadDemoState();
    return { activeBoardId: state.activeBoardId, boards: orderedSummaries(state) };
  },

  async getBoard(id: string): Promise<Board> {
    const state = loadDemoState();
    const found = state.boards[id];
    if (!found) throw new Error(t("demo.notFound"));
    return cloneBoard(found);
  },

  async getBoardMeta(id: string): Promise<BoardMetaResponse> {
    const state = loadDemoState();
    const found = state.boards[id];
    if (!found) throw new Error(t("demo.notFound"));
    return {
      id: found.id,
      name: found.name,
      rev: found.rev ?? 1,
      updatedAt: found.updatedAt,
      archived: found.archived,
    };
  },

  async createBoard(name?: string): Promise<BoardMutationResponse> {
    const state = loadDemoState();
    const now = new Date().toISOString();
    const cleanName = name?.trim() || t("demo.draftName", { n: Object.keys(state.boards).length + 1 });
    const created: Board = {
      id: newDemoBoardId(),
      name: cleanName,
      archived: false,
      createdAt: now,
      updatedAt: now,
      rev: 1,
      schemaVersion: 2,
      root: { viewport: { x: 0, y: 0, scale: 1 }, nodes: [], edges: [] },
    };
    persistDemoState({
      activeBoardId: created.id,
      order: [created.id, ...state.order],
      boards: { ...state.boards, [created.id]: created },
    });
    return { board: cloneBoard(created), summary: computeLocalBoardSummary(created) };
  },

  async saveBoard(id: string, payload: SaveBoardPayload): Promise<BoardMutationResponse> {
    const state = loadDemoState();
    const existing = state.boards[id];
    const now = new Date().toISOString();
    const base: Board = existing
      ? cloneBoard(existing)
      : {
          id,
          name: payload.name?.trim() || t("demo.localBoardName"),
          archived: false,
          createdAt: now,
          updatedAt: now,
          rev: 0,
          schemaVersion: 2,
          root: { viewport: { x: 0, y: 0, scale: 1 }, nodes: [], edges: [] },
        };
    const saved: Board = {
      ...base,
      name: payload.name !== undefined ? payload.name.trim() || base.name : base.name,
      archived: payload.archived !== undefined ? payload.archived : base.archived,
      sweptLog: payload.sweptLog !== undefined ? payload.sweptLog : base.sweptLog,
      root: payload.root !== undefined ? payload.root : base.root,
      rev: (base.rev ?? 0) + 1,
      updatedAt: now,
      schemaVersion: 2,
    };
    const order = state.order.includes(id) ? state.order : [id, ...state.order];
    persistDemoState({
      activeBoardId: state.activeBoardId,
      order,
      boards: { ...state.boards, [id]: saved },
    });
    return { board: cloneBoard(saved), summary: computeLocalBoardSummary(saved) };
  },

  async setActiveBoard(id: string): Promise<OkResponse> {
    const state = loadDemoState();
    if (state.boards[id]) {
      persistDemoState({ ...state, activeBoardId: id });
    }
    return { ok: true };
  },

  async deleteBoard(id: string): Promise<OkResponse> {
    const state = loadDemoState();
    const remainingBoards = { ...state.boards };
    delete remainingBoards[id];
    const remainingOrder = state.order.filter((x) => x !== id);
    if (remainingOrder.length === 0) {
      resetDemoSandbox();
      return { ok: true };
    }
    persistDemoState({
      activeBoardId: state.activeBoardId === id ? remainingOrder[0] : state.activeBoardId,
      order: remainingOrder,
      boards: remainingBoards,
    });
    return { ok: true };
  },

  async getBoardRelations(id: string): Promise<BoardRelationsResponse> {
    const state = loadDemoState();
    const target = state.boards[id];
    if (!target) {
      return { boardId: id, backlinks: [], portalTargets: {} };
    }
    return buildOfflineBoardRelations(target, orderedBoards(state));
  },

  async search(query = ""): Promise<SearchResponse> {
    const state = loadDemoState();
    return { query, hits: searchBoardsList(orderedBoards(state), query) };
  },

  async triage(): Promise<WorkspaceTriageResponse> {
    const state = loadDemoState();
    const plan = buildWorkspaceExecutionPlan(orderedBoards(state));
    return {
      clarify: plan.clarify.map(toTriageItem),
      urgent: plan.urgent.map(toTriageItem),
      actionable: plan.actionable.map(toTriageItem),
      blocked: plan.blocked.map(toTriageItem),
      boardCount: plan.boardCount ?? 0,
      omittedLowSignalCount: plan.omittedLowSignalCount ?? 0,
    };
  },

  async quickToggleDone(
    boardId: string,
    path: string[],
    nodeId: string,
    opts?: { done?: boolean }
  ): Promise<QuickDoneResponse> {
    const state = loadDemoState();
    const existing = state.boards[boardId];
    if (!existing) throw new Error(t("demo.notFound"));
    let nextDone = false;
    const updated = updateLayerAtPath(existing, path, (layer) => {
      const node = layer.nodes.find((n) => n.id === nodeId);
      if (node) {
        node.done = opts?.done !== undefined ? opts.done : !node.done;
        nextDone = node.done;
      }
    });
    const saved: Board = {
      ...updated,
      rev: (existing.rev ?? 0) + 1,
      updatedAt: new Date().toISOString(),
    };
    persistDemoState({ ...state, boards: { ...state.boards, [boardId]: saved } });
    return { board: cloneBoard(saved), summary: computeLocalBoardSummary(saved), done: nextDone };
  },

  async aiStatus(): Promise<AIStatusResponse> {
    return { enabled: false, dailyLimit: 0, remaining: 0 };
  },

  async listBoardSources(): Promise<BoardSourcesResponse> {
    return { sources: [] };
  },

  async listBoardSnapshots(): Promise<ListBoardSnapshotsResponse> {
    return { snapshots: [] };
  },

  async listTrash(): Promise<ListTrashResponse> {
    return { items: [] };
  },

  async reorderBoards(order: string[]): Promise<ReorderBoardsResponse> {
    const state = loadDemoState();
    const valid = order.filter((id) => Boolean(state.boards[id]));
    for (const id of state.order) {
      if (!valid.includes(id) && state.boards[id]) valid.push(id);
    }
    const next = { ...state, order: valid };
    persistDemoState(next);
    return { ok: true, boards: orderedSummaries(next) };
  },

  async duplicateBoard(id: string, opts?: { asTemplate?: boolean }): Promise<BoardMutationResponse> {
    const state = loadDemoState();
    const src = state.boards[id];
    if (!src) throw new Error(t("demo.notFound"));
    const now = new Date().toISOString();
    const copy = cloneBoard(src);
    copy.id = newDemoBoardId();
    copy.name = opts?.asTemplate
      ? t("demo.templateSuffix", { name: src.name })
      : t("demo.copySuffix", { name: src.name });
    copy.archived = false;
    copy.createdAt = now;
    copy.updatedAt = now;
    copy.rev = 1;
    if (opts?.asTemplate) {
      copy.sweptLog = [];
      stripTemplateLayer(copy.root);
    }
    persistDemoState({
      activeBoardId: copy.id,
      order: [copy.id, ...state.order],
      boards: { ...state.boards, [copy.id]: copy },
    });
    return { board: cloneBoard(copy), summary: computeLocalBoardSummary(copy) };
  },

  async importBoard(board: Partial<Board>): Promise<BoardMutationResponse> {
    const state = loadDemoState();
    const now = new Date().toISOString();
    const imported: Board = {
      id: newDemoBoardId(),
      name: board.name?.trim() || t("demo.importedBoardName"),
      archived: Boolean(board.archived),
      createdAt: now,
      updatedAt: now,
      rev: 1,
      schemaVersion: 2,
      sweptLog: board.sweptLog,
      root: board.root
        ? cloneBoard({ ...createStarterBoard("tmp"), root: board.root }).root
        : { nodes: [], edges: [] },
    };
    persistDemoState({
      activeBoardId: imported.id,
      order: [imported.id, ...state.order],
      boards: { ...state.boards, [imported.id]: imported },
    });
    return { board: cloneBoard(imported), summary: computeLocalBoardSummary(imported) };
  },
};
