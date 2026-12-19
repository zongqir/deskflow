import { useCallback, useEffect, useRef, useState } from "react";
import { api, type BoardSourceRecord } from "../api/client.js";
import { t } from "../../shared/i18n/index.js";
import type { AuthState, ToastOptions } from "./useSessionSync.js";

export interface UseBoardSourcesParams {
  authState: AuthState;
  bootPending?: boolean;
  bootstrapSeed?: { seq: number; boardId: string | null; sources?: BoardSourceRecord[] } | null;
  isOffline: boolean;
  boardId: string | null;
  showToast: (text: string, opts?: ToastOptions) => void;
}

export interface BoardSourcesController {
  sources: BoardSourceRecord[];
  loading: boolean;
  refreshSources: () => Promise<void>;
  setSourcesForBoard: (targetBoardId: string, next: BoardSourceRecord[]) => void;
  deleteSource: (sourceId: string) => Promise<void>;
}

export function useBoardSources({
  authState,
  bootPending = false,
  bootstrapSeed,
  isOffline,
  boardId,
  showToast,
}: UseBoardSourcesParams): BoardSourcesController {
  const [sources, setSources] = useState<BoardSourceRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const consumedSeedKeyRef = useRef<string | null>(null);
  const activeSourceBoardIdRef = useRef<string | null>(null);

  const refreshSources = useCallback(async () => {
    if (authState !== "ready" || isOffline || !boardId) {
      setSources([]);
      return;
    }
    setLoading(true);
    try {
      const res = await api.listBoardSources(boardId);
      setSources(res.sources ?? []);
    } catch {
      setSources([]);
    } finally {
      setLoading(false);
    }
  }, [authState, boardId, isOffline]);

  useEffect(() => {
    if (bootPending) return;
    if (
      authState === "ready" &&
      !isOffline &&
      boardId &&
      bootstrapSeed?.sources &&
      bootstrapSeed.boardId === boardId
    ) {
      const key = `${bootstrapSeed.seq}:${boardId}`;
      if (consumedSeedKeyRef.current !== key) {
        consumedSeedKeyRef.current = key;
        activeSourceBoardIdRef.current = boardId;
        setSources(bootstrapSeed.sources);
        setLoading(false);
        return;
      }
      if (activeSourceBoardIdRef.current === boardId) {
        return;
      }
    }
    activeSourceBoardIdRef.current = boardId;
    void refreshSources();
  }, [authState, boardId, bootPending, bootstrapSeed, isOffline, refreshSources]);

  const setSourcesForBoard = useCallback(
    (targetBoardId: string, next: BoardSourceRecord[]) => {
      if (targetBoardId === boardId) {
        setSources(next);
      }
    },
    [boardId]
  );

  const deleteSource = useCallback(
    async (sourceId: string) => {
      if (!boardId || isOffline) return;
      try {
        const res = await api.deleteBoardSource(boardId, sourceId);
        setSources(res.sources ?? []);
        showToast(t("toast.sourceDeleted"));
      } catch {
        showToast(t("toast.deleteFailed"));
      }
    },
    [boardId, isOffline, showToast]
  );

  return {
    sources,
    loading,
    refreshSources,
    setSourcesForBoard,
    deleteSource,
  };
}
