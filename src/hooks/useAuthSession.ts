import { useCallback, useEffect, useRef, useState } from "react";
import type { Board } from "../../shared/types.js";
import { t } from "../../shared/i18n/index.js";
import { api, ApiError, type AIStatusResponse, type AuthUserInfo, type BoardSourceRecord, type BootstrapResponse } from "../api/client.js";
import { enterDemoMode, exitDemoMode, hasDemoQueryParam, isDemoMode, isStandaloneDemo } from "../api/demoState.js";
import { parseCardDeepLink } from "../../shared/deepLink.js";
import {
  clearAllOfflineData, getAllDirtyOfflineBoards, getBoardDirtyEntry, getPendingSyncDirtyBoards,
  hydrateOfflineCacheFromIdb, loadOfflineBoard, loadOfflineSession, saveOfflineBoard, saveOfflineSession,
} from "../domain/index.js";
import { clearBoardHistory, setBoardSilent, useBoardStore } from "../store/useBoardStore.js";
import { setActiveEditDraftContext } from "../editor/editDraftStorage.js";
import { clearSessionViewports } from "./viewportStorage.js";
import type { AuthState, ToastOptions } from "./useBoardSync.js";
import { broadcastTabSync } from "./useTabBroadcast.js";

export interface BootstrapSeed {
  seq: number;
  boardId: string | null;
  sources?: BoardSourceRecord[];
  aiStatus?: AIStatusResponse;
}

export interface UseAuthSessionParams {
  authState: AuthState;
  setAuthState: React.Dispatch<React.SetStateAction<AuthState>>;
  authUser: AuthUserInfo | null;
  setAuthUser: React.Dispatch<React.SetStateAction<AuthUserInfo | null>>;
  authUserRef: React.MutableRefObject<AuthUserInfo | null>;
  boardRef: React.MutableRefObject<Board | null>;
  lockedDraftRef: React.MutableRefObject<{ userId: string | null; board: Board } | null>;
  failedSaveBoardRef: React.MutableRefObject<Board | null>;
  syncServerVersion: (board: Board) => void;
  clearServerVersionCache: () => void;
  flushSave: () => Promise<void>;
  scheduleSave: (board: Board) => void;
  cancelPendingSave: () => void;
  syncDirtyOfflineBoards: () => Promise<void>;
  onInitBoardViewport: (board: Board, opts?: { forceIfUnmoved?: boolean }) => void;
  onResetCanvasUi: () => void;
  setPath?: React.Dispatch<React.SetStateAction<string[]>>;
  pendingFocusNodeIdRef?: React.MutableRefObject<string | null>;
  showToast: (text: string, opts?: ToastOptions) => void;
}

export function useAuthSession({
  authState, setAuthState, authUser, setAuthUser, authUserRef, boardRef,
  lockedDraftRef, failedSaveBoardRef, syncServerVersion, clearServerVersionCache,
  flushSave, scheduleSave, cancelPendingSave, syncDirtyOfflineBoards,
  onInitBoardViewport, onResetCanvasUi, setPath, pendingFocusNodeIdRef, showToast,
}: UseAuthSessionParams) {
  const authEnabledRef = useRef(false);
  const setBoards = useBoardStore((s) => s.setBoards);
  const setSaveState = useBoardStore((s) => s.setSaveState);
  const setIsOffline = useBoardStore((s) => s.setIsOffline);
  const setConflictRemoteBoard = useBoardStore((s) => s.setConflictRemoteBoard);
  const [hasProbed] = useState(true);
  const [bootPending, setBootPending] = useState(true);
  const [bootstrapSeed, setBootstrapSeed] = useState<BootstrapSeed | null>(null);
  const bootSeqRef = useRef(0);
  const idleHydrateTimerRef = useRef<number | null>(null);

  const scheduleFullIdbHydration = useCallback(() => {
    if (idleHydrateTimerRef.current !== null || typeof window === "undefined") return;
    const run = () => {
      idleHydrateTimerRef.current = null;
      void hydrateOfflineCacheFromIdb();
    };
    const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
    idleHydrateTimerRef.current = ric ? ric(run, { timeout: 2500 }) : window.setTimeout(run, 1500);
  }, []);

  useEffect(() => {
    return () => {
      if (idleHydrateTimerRef.current === null || typeof window === "undefined") return;
      const cic = (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
      if (cic) cic(idleHydrateTimerRef.current);
      else window.clearTimeout(idleHydrateTimerRef.current);
      idleHydrateTimerRef.current = null;
    };
  }, []);

  const enterOfflineFromCache = useCallback((): boolean => {
    const cached = loadOfflineSession();
    if (!cached || cached.boards.length === 0) return false;
    const candidateIds = [cached.activeBoardId, ...cached.boards.map((b) => b.id)].filter(
      (x): x is string => Boolean(x)
    );

    let loadedBoard: Board | null = null;
    for (const id of candidateIds) {
      const b = loadOfflineBoard(id);
      if (b) {
        loadedBoard = b;
        break;
      }
    }
    if (!loadedBoard) return false;

    authEnabledRef.current = cached.authEnabled;
    setAuthUser(cached.user);
    setBoards(cached.boards);
    syncServerVersion(loadedBoard);
    clearBoardHistory();
    boardRef.current = loadedBoard;
    setBoardSilent(loadedBoard);
    onInitBoardViewport(loadedBoard);
    setIsOffline(true);
    setSaveState(getAllDirtyOfflineBoards().length > 0 ? "saving" : "saved");
    setAuthState("ready");
    showToast(t("toast.offlineLoaded"));
    return true;
  }, [
    boardRef, onInitBoardViewport, setAuthState, setAuthUser, setBoards, setIsOffline,
    setSaveState, showToast, syncServerVersion,
  ]);

  const applyViewportOrDeepLink = useCallback(
    (b: Board) => {
      const bootLink = parseCardDeepLink(window.location.href, window.location.origin);
      if (bootLink && bootLink.boardId === b.id && setPath && pendingFocusNodeIdRef) {
        pendingFocusNodeIdRef.current = bootLink.nodeId;
        setPath(bootLink.path);
      } else {
        onInitBoardViewport(b);
      }
    },
    [onInitBoardViewport, pendingFocusNodeIdRef, setPath]
  );

  const applyBootstrapPayload = useCallback(
    async (
      res: BootstrapResponse,
      opts: { optimisticBoard: Board | null; restoredDraft?: Board | null }
    ) => {
      authEnabledRef.current = res.authEnabled;
      if (!res.authenticated) {
        if (opts.optimisticBoard && boardRef.current && boardRef.current !== opts.optimisticBoard) {
          lockedDraftRef.current = {
            userId: authUserRef.current?.id ?? null,
            board: boardRef.current,
          };
        }
        clearBoardHistory();
        boardRef.current = null;
        setBoardSilent(null);
        setBoards([]);
        setAuthUser(null);
        authUserRef.current = null;
        onResetCanvasUi();
        setBootstrapSeed(null);
        setBootPending(false);
        setAuthState("locked");
        return;
      }

      const demo = isDemoMode();
      setAuthUser(res.user);
      authUserRef.current = res.user;
      const boardsList = res.boards ?? [];
      setBoards(boardsList);

      if (!demo) {
        const prevRevs = loadOfflineSession()?.boardRevs ?? {};
        const nextRevs =
          res.board && typeof res.board.rev === "number"
            ? { ...prevRevs, [res.board.id]: res.board.rev }
            : prevRevs;
        saveOfflineSession({
          authEnabled: res.authEnabled,
          user: res.user,
          activeBoardId: res.activeBoardId ?? null,
          boards: boardsList,
          ...(Object.keys(nextRevs).length > 0 ? { boardRevs: nextRevs } : {}),
        });
      }

      const { restoredDraft, optimisticBoard } = opts;
      let loaded: Board;
      let activeBoardId = res.boardId ?? null;
      let createdSummary: (typeof boardsList)[number] | null = null;

      if (restoredDraft && restoredDraft.id !== res.boardId) {
        loaded = await api.getBoard(restoredDraft.id);
        activeBoardId = loaded.id;
      } else if (res.boardUnchanged && res.boardId) {
        loaded =
          loadOfflineBoard(res.boardId) ??
          optimisticBoard ??
          (await api.getBoard(res.boardId));
      } else if (res.board) {
        loaded = res.board;
      } else if (res.boardId) {
        loaded = await api.getBoard(res.boardId);
      } else {
        const created = await api.createBoard();
        loaded = created.board;
        activeBoardId = created.board.id;
        createdSummary = created.summary;
      }

      if (createdSummary) {
        setBoards([createdSummary]);
        if (!demo) {
          saveOfflineSession({
            authEnabled: res.authEnabled, user: res.user, activeBoardId: createdSummary.id,
            boards: [createdSummary],
            boardRevs: typeof loaded.rev === "number" ? { [loaded.id]: loaded.rev } : undefined,
          });
        }
      }

      const dirtyForTarget = !demo && loaded ? getBoardDirtyEntry(loaded.id) : null;
      const userEditedOptimistically = Boolean(
        optimisticBoard && boardRef.current && boardRef.current !== optimisticBoard
      );

      if (loaded) {
        syncServerVersion(loaded);
        if (!demo && !dirtyForTarget) saveOfflineBoard(loaded);
      }

      if (userEditedOptimistically) {
        if (getPendingSyncDirtyBoards().length > 0) void syncDirtyOfflineBoards();
      } else if (
        optimisticBoard &&
        loaded &&
        optimisticBoard.id === loaded.id &&
        optimisticBoard.rev === loaded.rev &&
        optimisticBoard.updatedAt === loaded.updatedAt &&
        !dirtyForTarget &&
        !restoredDraft
      ) {
        setSaveState("saved");
      } else if (loaded) {
        const keepViewport = Boolean(optimisticBoard && optimisticBoard.id === loaded.id);
        clearBoardHistory();
        if (restoredDraft && restoredDraft.id === loaded.id) {
          const mergedDraft: Board = { ...restoredDraft };
          boardRef.current = mergedDraft;
          setBoardSilent(mergedDraft);
          onInitBoardViewport(mergedDraft, keepViewport ? { forceIfUnmoved: true } : undefined);
          scheduleSave(mergedDraft);
          showToast(t("toast.recoveredBeforeLock"));
        } else if (dirtyForTarget) {
          boardRef.current = dirtyForTarget.board;
          setBoardSilent(dirtyForTarget.board);
          onInitBoardViewport(dirtyForTarget.board, keepViewport ? { forceIfUnmoved: true } : undefined);
          if (dirtyForTarget.conflictRemote) {
            setConflictRemoteBoard(loaded, dirtyForTarget.baseBoard ?? null);
            setSaveState("error");
            showToast(t("toast.unresolvedConflict"));
          } else {
            void syncDirtyOfflineBoards();
          }
        } else {
          boardRef.current = loaded;
          setBoardSilent(loaded);
          if (keepViewport) onInitBoardViewport(loaded, { forceIfUnmoved: true });
          else applyViewportOrDeepLink(loaded);
          setSaveState("saved");
        }
      }

      if (!dirtyForTarget?.conflictRemote) setConflictRemoteBoard(null);
      if (!demo && getPendingSyncDirtyBoards().length > 0) void syncDirtyOfflineBoards();
      setIsOffline(false);
      bootSeqRef.current += 1;
      setBootstrapSeed({
        seq: bootSeqRef.current,
        boardId: loaded?.id ?? activeBoardId,
        sources: loaded.id === res.boardId || Boolean(createdSummary) ? res.sources : undefined,
        aiStatus: res.aiStatus,
      });
      setBootPending(false);
      setAuthState("ready");
      if (!demo) scheduleFullIdbHydration();
    },
    [
      applyViewportOrDeepLink, authUserRef, boardRef, lockedDraftRef, onInitBoardViewport,
      onResetCanvasUi, scheduleFullIdbHydration, scheduleSave, setAuthState, setAuthUser,
      setBoards, setConflictRemoteBoard, setIsOffline, setSaveState, showToast,
      syncDirtyOfflineBoards, syncServerVersion,
    ]
  );

  const probeSession = useCallback(async () => {
    setBootPending(true);
    setAuthState("checking");
    if (hasDemoQueryParam() && !isDemoMode()) enterDemoMode({ updateUrl: false });
    const demo = isDemoMode();

    const rawUrlBoard = new URLSearchParams(window.location.search).get("board");
    const validUrlBoard =
      rawUrlBoard && /^[a-zA-Z0-9_-]{1,64}$/.test(rawUrlBoard) ? rawUrlBoard : null;
    const cachedMeta = demo ? null : loadOfflineSession();
    const cachedTargetId = validUrlBoard
      ? cachedMeta?.boards.some((b) => b.id === validUrlBoard)
        ? validUrlBoard
        : null
      : (cachedMeta?.activeBoardId ?? cachedMeta?.boards[0]?.id ?? null);
    const knownRev = cachedTargetId ? (cachedMeta?.boardRevs?.[cachedTargetId] ?? null) : null;

    // Fire network immediately without blocking on IndexedDB.
    const bootPromise = api.bootstrap({
      board: validUrlBoard,
      knownBoardId: cachedTargetId,
      knownRev,
      timeoutMs: 6000,
    });

    let settled = false;
    let optimisticBoard: Board | null = null;
    const idbPromise =
      cachedMeta && cachedTargetId
        ? hydrateOfflineCacheFromIdb({ bootBoardId: cachedTargetId })
            .then(() => {
              if (settled) return;
              const dirty = getBoardDirtyEntry(cachedTargetId);
              const cached = dirty?.board ?? loadOfflineBoard(cachedTargetId);
              if (!cached) return;
              optimisticBoard = cached;
              authEnabledRef.current = cachedMeta.authEnabled;
              setAuthUser(cachedMeta.user);
              authUserRef.current = cachedMeta.user;
              setBoards(cachedMeta.boards);
              syncServerVersion(cached);
              clearBoardHistory();
              boardRef.current = cached;
              setBoardSilent(cached);
              applyViewportOrDeepLink(cached);
              setSaveState(dirty ? "saving" : "saved");
              setAuthState("ready");
            })
            .catch(() => {})
        : Promise.resolve();

    try {
      const res = await bootPromise;
      settled = true;
      if (res.boardUnchanged) await idbPromise;
      await applyBootstrapPayload(res, { optimisticBoard });
    } catch (err) {
      settled = true;
      if (err instanceof ApiError && err.status === 401) {
        setBootPending(false);
        setAuthState("locked");
        return;
      }
      await hydrateOfflineCacheFromIdb();
      setBootPending(false);
      if (optimisticBoard) {
        setIsOffline(true);
        showToast(t("toast.offlineLoaded"));
        return;
      }
      if (enterOfflineFromCache()) return;
      setSaveState("error");
      setAuthState("offline");
      showToast(t("toast.serverUnreachable"));
    }
  }, [
    applyBootstrapPayload, applyViewportOrDeepLink, authUserRef, boardRef, enterOfflineFromCache,
    setAuthState, setAuthUser, setBoards, setIsOffline, setSaveState, showToast, syncServerVersion,
  ]);

  useEffect(() => {
    if (hasProbed) void probeSession();
  }, [hasProbed, probeSession]);

  const handleLoginSuccess = useCallback(
    async (user: AuthUserInfo | null) => {
      const cachedMeta = loadOfflineSession();
      if (cachedMeta && (cachedMeta.user?.id ?? null) !== (user?.id ?? null)) {
        clearAllOfflineData();
        clearSessionViewports();
      }
      const pendingDraft = lockedDraftRef.current;
      lockedDraftRef.current = null;
      const canRestore =
        pendingDraft && pendingDraft.userId === (user?.id ?? null) ? pendingDraft.board : null;

      clearBoardHistory();
      boardRef.current = null;
      setBoardSilent(null);
      setBoards([]);
      setConflictRemoteBoard(null);
      onResetCanvasUi();
      setAuthUser(user);
      authUserRef.current = user;
      setBootPending(true);
      setAuthState("ready");
      const rawUrlBoard = new URLSearchParams(window.location.search).get("board");
      const validUrlBoard =
        rawUrlBoard && /^[a-zA-Z0-9_-]{1,64}$/.test(rawUrlBoard) ? rawUrlBoard : null;
      try {
        const res = await api.bootstrap({
          board: canRestore?.id ?? validUrlBoard,
          timeoutMs: 6000,
        });
        await applyBootstrapPayload(res, { optimisticBoard: null, restoredDraft: canRestore });
      } catch (err) {
        setBootPending(false);
        if (err instanceof ApiError && err.status === 401) {
          setAuthState("locked");
          return;
        }
        if (enterOfflineFromCache()) return;
        setSaveState("error");
        setAuthState("offline");
        showToast(t("toast.serverUnreachable"));
      }
    },
    [
      applyBootstrapPayload, authUserRef, boardRef, enterOfflineFromCache, lockedDraftRef,
      onResetCanvasUi, setAuthState, setAuthUser, setBoards, setConflictRemoteBoard,
      setSaveState, showToast,
    ]
  );

  const handleEnterDemo = useCallback(() => {
    enterDemoMode();
    void probeSession();
  }, [probeSession]);

  const handleResetDemo = useCallback(() => {
    if (!isDemoMode()) return;
    cancelPendingSave();
    void import("../api/demoSandbox.js").then(({ resetDemoSandbox }) => {
      if (!isDemoMode()) return;
      const { board: fresh, boards: nextBoards } = resetDemoSandbox();
      syncServerVersion(fresh);
      clearBoardHistory();
      boardRef.current = fresh;
      setBoardSilent(fresh);
      setBoards(nextBoards);
      setConflictRemoteBoard(null);
      setSaveState("saved");
      onResetCanvasUi();
      onInitBoardViewport(fresh, { forceIfUnmoved: true });
      showToast(t("toast.starterReset"));
    });
  }, [boardRef, cancelPendingSave, onInitBoardViewport, onResetCanvasUi, setBoards, setConflictRemoteBoard, setSaveState, showToast, syncServerVersion]);

  const handleLogout = useCallback(async () => {
    if (isStandaloneDemo()) return;
    const wasDemo = isDemoMode();
    if (wasDemo) {
      cancelPendingSave();
      exitDemoMode();
    } else {
      await flushSave();
      try { await api.authLogout(); } catch { /* ignore */ }
      setActiveEditDraftContext(null);
      clearAllOfflineData();
      clearSessionViewports();
      broadcastTabSync({ type: "logged_out" });
    }
    clearServerVersionCache();
    failedSaveBoardRef.current = null;
    lockedDraftRef.current = null;
    clearBoardHistory();
    boardRef.current = null;
    setBoardSilent(null);
    setBoards([]);
    setConflictRemoteBoard(null);
    setIsOffline(false);
    setBootstrapSeed(null);
    setBootPending(false);
    onResetCanvasUi();
    setAuthUser(null);
    setAuthState("locked");
  }, [boardRef, cancelPendingSave, clearServerVersionCache, failedSaveBoardRef, flushSave, lockedDraftRef, onResetCanvasUi, setAuthState, setAuthUser, setBoards, setConflictRemoteBoard, setIsOffline]);

  return {
    authState, authUser, isDemo: isDemoMode(), bootPending, bootstrapSeed,
    probeSession, handleLoginSuccess, handleEnterDemo, handleResetDemo, handleLogout,
  };
}
