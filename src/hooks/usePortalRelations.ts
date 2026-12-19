import { useCallback, useEffect, useRef, useState } from "react";
import type { Board, BoardRelationsResponse, BoardSummary } from "../../shared/types.js";
import { api } from "../api/client.js";
import {
  buildOfflineBoardRelations,
  loadAllOfflineBoards,
  pushPortalReturnStack,
  type PortalReturnEntry,
} from "../domain/index.js";

const PORTAL_RETURN_KEY = "deskflow:portal-return-stack";

function loadReturnStack(): PortalReturnEntry[] {
  try {
    const raw = window.sessionStorage.getItem(PORTAL_RETURN_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PortalReturnEntry[]) : [];
  } catch {
    return [];
  }
}

function saveReturnStack(stack: PortalReturnEntry[]): void {
  try {
    if (stack.length === 0) window.sessionStorage.removeItem(PORTAL_RETURN_KEY);
    else window.sessionStorage.setItem(PORTAL_RETURN_KEY, JSON.stringify(stack));
  } catch {
    // ignore storage quota failures
  }
}

export interface UsePortalRelationsParams {
  board: Board | null;
  boards: BoardSummary[];
  isOffline: boolean;
  authReady: boolean;
  bootPending?: boolean;
}

export function usePortalRelations({
  board,
  boards,
  isOffline,
  authReady,
  bootPending = false,
}: UsePortalRelationsParams) {
  const [relations, setRelations] = useState<BoardRelationsResponse | null>(null);
  const [returnStack, setReturnStack] = useState<PortalReturnEntry[]>(() => loadReturnStack());
  const returnStackRef = useRef<PortalReturnEntry[]>(returnStack);
  returnStackRef.current = returnStack;
  const seqRef = useRef(0);
  const boardKnown = Boolean(board && boards.some((b) => b.id === board.id));

  const refreshRelations = useCallback(async () => {
    if (!board || !authReady || bootPending || !boardKnown) {
      if (!board || !authReady) setRelations(null);
      return;
    }
    const seq = ++seqRef.current;
    if (isOffline) {
      const offlineBoards = loadAllOfflineBoards();
      if (seq === seqRef.current) {
        setRelations(buildOfflineBoardRelations(board, offlineBoards));
      }
      return;
    }
    try {
      const res = await api.getBoardRelations(board.id);
      if (seq === seqRef.current) setRelations(res);
    } catch {
      const offlineBoards = loadAllOfflineBoards();
      if (seq === seqRef.current) {
        setRelations(buildOfflineBoardRelations(board, offlineBoards));
      }
    }
  }, [authReady, board, boardKnown, bootPending, isOffline]);

  const boardId = board?.id ?? null;
  const boardRev = board?.rev ?? 0;
  const boardUpdated = board?.updatedAt ?? "";
  const boardsSig = boards.map((b) => `${b.id}:${b.archived ? 1 : 0}:${b.cardCount}:${b.doneCount ?? 0}`).join("|");

  useEffect(() => {
    if (!boardId || !authReady) {
      setRelations(null);
      return;
    }
    if (bootPending || !boardKnown) return;
    void refreshRelations();
  }, [authReady, boardId, boardKnown, boardRev, boardUpdated, boardsSig, bootPending, refreshRelations]);

  const pushReturn = useCallback((entry: PortalReturnEntry) => {
    const next = pushPortalReturnStack(returnStackRef.current, entry);
    returnStackRef.current = next;
    saveReturnStack(next);
    setReturnStack(next);
  }, []);

  const popReturn = useCallback((): PortalReturnEntry | null => {
    const prev = returnStackRef.current;
    if (prev.length === 0) return null;
    const popped = prev[prev.length - 1];
    const next = prev.slice(0, -1);
    returnStackRef.current = next;
    saveReturnStack(next);
    setReturnStack(next);
    return popped;
  }, []);

  const clearReturn = useCallback(() => {
    returnStackRef.current = [];
    saveReturnStack([]);
    setReturnStack([]);
  }, []);

  // Only show the top return entry if it points to a different board than the currently open board
  const activeReturn =
    returnStack.length > 0 && boardId && returnStack[returnStack.length - 1].boardId !== boardId
      ? returnStack[returnStack.length - 1]
      : null;

  return {
    relations,
    refreshRelations,
    activeReturn,
    pushReturn,
    popReturn,
    clearReturn,
  };
}
