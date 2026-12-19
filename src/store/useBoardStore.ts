import { create, useStore } from "zustand";
import { temporal } from "zundo";
import type { Board, BoardSummary } from "../../shared/types.js";
import { formatIsoDate } from "../../shared/deadline.js";
import { migrateBoardToV2 } from "../domain/layerGeometry.js";

export type SaveState = "saved" | "saving" | "error";

interface BoardStoreState {
  board: Board | null;
  boards: BoardSummary[];
  saveState: SaveState;
  isOffline: boolean;
  conflictRemoteBoard: Board | null;
  conflictBaseBoard: Board | null;
  dayKey: string;
  setBoard: (board: Board | null) => void;
  setBoards: (next: BoardSummary[] | ((prev: BoardSummary[]) => BoardSummary[])) => void;
  setSaveState: (state: SaveState) => void;
  setIsOffline: (offline: boolean) => void;
  setConflictRemoteBoard: (remote: Board | null, base?: Board | null) => void;
  setDayKey: (dayKey: string) => void;
}

export const useBoardStore = create<BoardStoreState>()(
  temporal(
    (set) => ({
      board: null,
      boards: [],
      saveState: "saved",
      isOffline: false,
      conflictRemoteBoard: null,
      conflictBaseBoard: null,
      dayKey: formatIsoDate(new Date()),
      setBoard: (board) => set({ board: board ? migrateBoardToV2(board) : null }),
      setBoards: (next) =>
        set((state) => ({
          boards: typeof next === "function" ? next(state.boards) : next,
        })),
      setSaveState: (saveState) => set({ saveState }),
      setIsOffline: (isOffline) => set({ isOffline }),
      setConflictRemoteBoard: (conflictRemoteBoard, conflictBaseBoard = null) =>
        set({
          conflictRemoteBoard,
          conflictBaseBoard: conflictRemoteBoard ? conflictBaseBoard : null,
        }),
      setDayKey: (dayKey) => set((state) => (state.dayKey === dayKey ? state : { dayKey })),
    }),
    {
      limit: 80,
      partialize: (state) => ({ board: state.board }),
      equality: (past, current) => past.board === current.board,
    }
  )
);

/** Update active board without recording an undo snapshot (used for loads and server rev sync) */
export function setBoardSilent(board: Board | null): void {
  const normalized = board ? migrateBoardToV2(board) : null;
  const temp = useBoardStore.temporal.getState();
  temp.pause();
  useBoardStore.setState({ board: normalized });
  temp.resume();
}

export function clearBoardHistory(): void {
  useBoardStore.temporal.getState().clear();
}

export function useCanUndo(): boolean {
  return useStore(useBoardStore.temporal, (state) => state.pastStates.length > 0);
}

export function useCanRedo(): boolean {
  return useStore(useBoardStore.temporal, (state) => state.futureStates.length > 0);
}

export function performBoardUndo(): Board | null {
  const temp = useBoardStore.temporal.getState();
  if (temp.pastStates.length === 0) return null;
  temp.undo();
  return useBoardStore.getState().board;
}

export function useDayKey(): string {
  return useBoardStore((s) => s.dayKey);
}

export function performBoardRedo(): Board | null {
  const temp = useBoardStore.temporal.getState();
  if (temp.futureStates.length === 0) return null;
  temp.redo();
  return useBoardStore.getState().board;
}
