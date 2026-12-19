export interface EditDraftContext {
  boardId: string;
  path: string[];
  nodeId: string;
}

export interface StoredEditDraft extends EditDraftContext {
  html: string;
  savedAt: number;
}

const DRAFT_STORAGE_KEY = "deskflow-edit-draft:v1";
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

let activeCtx: EditDraftContext | null = null;

export function setActiveEditDraftContext(ctx: EditDraftContext | null): void {
  activeCtx = ctx ? { boardId: ctx.boardId, path: [...ctx.path], nodeId: ctx.nodeId } : null;
}

export function getActiveEditDraftContext(): EditDraftContext | null {
  return activeCtx;
}

export function persistEditDraft(html: string, ctx: EditDraftContext | null = activeCtx): void {
  if (!ctx || typeof localStorage === "undefined") return;
  const payload: StoredEditDraft = {
    boardId: ctx.boardId,
    path: [...ctx.path],
    nodeId: ctx.nodeId,
    html,
    savedAt: Date.now(),
  };
  try {
    localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage quota restrictions
  }
}

export function clearEditDraft(nodeId?: string): void {
  if (typeof localStorage === "undefined") return;
  try {
    if (nodeId) {
      const existing = readRawEditDraft();
      if (existing && existing.nodeId !== nodeId) return;
    }
    localStorage.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    // ignore
  }
}

function readRawEditDraft(nowMs = Date.now()): StoredEditDraft | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredEditDraft>;
    if (
      !parsed ||
      typeof parsed.boardId !== "string" ||
      typeof parsed.nodeId !== "string" ||
      typeof parsed.html !== "string" ||
      !Array.isArray(parsed.path) ||
      typeof parsed.savedAt !== "number"
    ) {
      localStorage.removeItem(DRAFT_STORAGE_KEY);
      return null;
    }
    if (nowMs - parsed.savedAt > DRAFT_TTL_MS) {
      localStorage.removeItem(DRAFT_STORAGE_KEY);
      return null;
    }
    return {
      boardId: parsed.boardId,
      path: parsed.path.filter((s): s is string => typeof s === "string"),
      nodeId: parsed.nodeId,
      html: parsed.html,
      savedAt: parsed.savedAt,
    };
  } catch {
    return null;
  }
}

export function loadEditDraftForBoard(boardId: string, nowMs = Date.now()): StoredEditDraft | null {
  const draft = readRawEditDraft(nowMs);
  if (!draft || draft.boardId !== boardId) return null;
  return draft;
}
