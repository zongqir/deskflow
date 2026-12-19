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
  const reqSeqRef = useRef(0);

  const refreshSources = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    if (authState !== "ready" || isOffline || !boardId) {
      setSources([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await api.listBoardSources(boardId);
      if (seq !== reqSeqRef.current || activeSourceBoardIdRef.current !== boardId) return;
      setSources(res.sources ?? []);
    } catch {
      if (seq !== reqSeqRef.current || activeSourceBoardIdRef.current !== boardId) return;
      setSources([]);
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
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
        const targetBoardId = boardId;
        const res = await api.deleteBoardSource(targetBoardId, sourceId);
        if (activeSourceBoardIdRef.current === targetBoardId) {
          setSources(res.sources ?? []);
        }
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
