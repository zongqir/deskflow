import { create } from "zustand";
import { useBoardStore } from "./useBoardStore.js";

export const BOARD_SHOW_TIME_STORAGE_KEY = "deskflow-board-show-time-v1";

function loadShowCardTimeMap(): Record<string, true> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(BOARD_SHOW_TIME_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, true> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (k && v === true) out[k] = true;
    }
    return out;
  } catch {
    return {};
  }
}

function saveShowCardTimeMap(map: Record<string, true>): void {
  if (typeof window === "undefined") return;
  try {
    const keys = Object.keys(map);
    if (keys.length === 0) {
      window.localStorage.removeItem(BOARD_SHOW_TIME_STORAGE_KEY);
    } else {
      window.localStorage.setItem(BOARD_SHOW_TIME_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore storage quota/private-mode errors
  }
}

interface BoardPrefsState {
  showCardTimeByBoard: Record<string, true>;
  setBoardShowCardTime: (boardId: string, show: boolean) => void;
  toggleBoardShowCardTime: (boardId?: string | null) => boolean;
  reloadFromStorage: () => void;
}

/**
 * Local per-board display preferences (stored in localStorage, zero server/schema overhead).
 * Cards always stamp `createdAt` silently; this store only toggles whether the card face displays it.
 */
export const useBoardPrefsStore = create<BoardPrefsState>((set, get) => ({
  showCardTimeByBoard: loadShowCardTimeMap(),
  setBoardShowCardTime: (boardId, show) => {
    if (!boardId) return;
    const prev = get().showCardTimeByBoard;
    const currentlyOn = Boolean(prev[boardId]);
    if (currentlyOn === show) return;
    const next = { ...prev };
    if (show) next[boardId] = true;
    else delete next[boardId];
    saveShowCardTimeMap(next);
    set({ showCardTimeByBoard: next });
  },
  toggleBoardShowCardTime: (boardId) => {
    const targetId = boardId === undefined ? (useBoardStore.getState().board?.id ?? null) : boardId;
    if (!targetId) return false;
    const nextVal = !get().showCardTimeByBoard[targetId];
    get().setBoardShowCardTime(targetId, nextVal);
    return nextVal;
  },
  reloadFromStorage: () => set({ showCardTimeByBoard: loadShowCardTimeMap() }),
}));

export function useShowCardTime(boardId?: string | null): boolean {
  const activeId = useBoardStore((s) => s.board?.id ?? null);
  const id = boardId === undefined ? activeId : boardId;
  return useBoardPrefsStore((s) => (id ? Boolean(s.showCardTimeByBoard[id]) : false));
}
