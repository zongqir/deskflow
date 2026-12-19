import { useEffect, useRef, useState } from "react";
import type { Board, ViewportState } from "../../shared/types.js";
import { DEEP_LINK_EVENT, type CardDeepLink } from "../../shared/deepLink.js";
import type { AuthUserInfo } from "../api/client.js";
import { getDemoUser, isDemoMode } from "../api/demoState.js";
import { setBoardSilent, useBoardStore } from "../store/useBoardStore.js";
import { LOCALE_CHANGED_EVENT, type Locale } from "./useLocale.js";
import { useBoardSync, type AuthState, type SaveState, type ToastOptions } from "./useBoardSync.js";
import { useAuthSession } from "./useAuthSession.js";
import { useBoardCrud } from "./useBoardCrud.js";

export type { AuthState, SaveState, ToastOptions };

export interface UseSessionSyncParams {
  pathRef: React.MutableRefObject<string[]>;
  setPath: React.Dispatch<React.SetStateAction<string[]>>;
  pendingFocusNodeIdRef: React.MutableRefObject<string | null>;
  showToast: (text: string, opts?: ToastOptions) => void;
  triggerPop: (id: string) => void;
  onInitBoardViewport: (board: Board, opts?: { forceIfUnmoved?: boolean }) => void;
  onViewportChange: (vp: ViewportState) => void;
  onClearSelectionAndEditing: () => void;
  onResetCanvasUi: () => void;
  onPrepareJump?: () => void;
  onSelectNode?: (nodeId: string) => void;
  isEditing?: boolean;
}

export function useSessionSync({
  pathRef,
  setPath,
  pendingFocusNodeIdRef,
  showToast,
  triggerPop,
  onInitBoardViewport,
  onViewportChange,
  onClearSelectionAndEditing,
  onResetCanvasUi,
  onPrepareJump,
  onSelectNode,
  isEditing = false,
}: UseSessionSyncParams) {
  const [authState, setAuthState] = useState<AuthState>("checking");
  const [authUser, setAuthUser] = useState<AuthUserInfo | null>(null);
  const [bootPending, setBootPending] = useState(true);
  const authUserRef = useRef<AuthUserInfo | null>(authUser);
  authUserRef.current = authUser;

  const sync = useBoardSync({
    authState,
    bootPending,
    pathRef,
    setPath,
    authUserRef,
    setAuthState,
    showToast,
    onClearSelectionAndEditing,
    isEditing,
  });

  const auth = useAuthSession({
    authState,
    setAuthState,
    authUser,
    setAuthUser,
    authUserRef,
    boardRef: sync.boardRef,
    lockedDraftRef: sync.lockedDraftRef,
    failedSaveBoardRef: sync.failedSaveBoardRef,
    syncServerVersion: sync.syncServerVersion,
    clearServerVersionCache: sync.clearServerVersionCache,
    flushSave: sync.flushSave,
    scheduleSave: sync.scheduleSave,
    cancelPendingSave: sync.cancelPendingSave,
    syncDirtyOfflineBoards: sync.syncDirtyOfflineBoards,
    onInitBoardViewport,
    onResetCanvasUi,
    setPath,
    pendingFocusNodeIdRef,
    showToast,
  });

  useEffect(() => {
    setBootPending(auth.bootPending);
  }, [auth.bootPending]);

  const crud = useBoardCrud({
    boardRef: sync.boardRef,
    isOfflineRef: sync.isOfflineRef,
    pathRef,
    setPath,
    pendingFocusNodeIdRef,
    syncServerVersion: sync.syncServerVersion,
    flushSave: sync.flushSave,
    cancelPendingSave: sync.cancelPendingSave,
    mutateBoard: sync.mutateBoard,
    onInitBoardViewport,
    onViewportChange,
    onResetCanvasUi,
    triggerPop,
    showToast,
  });

  const { handleJumpToSearchHit } = crud;
  useEffect(() => {
    if (!onPrepareJump || !onSelectNode) return;
    const onDeepLink = (ev: Event) => {
      const detail = (ev as CustomEvent<CardDeepLink>).detail;
      if (!detail?.boardId || !detail?.nodeId) return;
      void handleJumpToSearchHit(
        {
          boardId: detail.boardId,
          boardName: "",
          archived: false,
          nodeId: detail.nodeId,
          path: detail.path ?? [],
          trail: [],
          title: "",
          snippet: "",
          weight: 0,
          flow: "none",
          done: false,
          urgent: false,
          overdue: false,
        },
        onPrepareJump,
        onSelectNode
      );
    };
    window.addEventListener(DEEP_LINK_EVENT, onDeepLink);
    return () => window.removeEventListener(DEEP_LINK_EVENT, onDeepLink);
  }, [handleJumpToSearchHit, onPrepareJump, onSelectNode]);

  const { syncServerVersion, boardRef } = sync;
  useEffect(() => {
    const onLocaleChanged = (ev: Event) => {
      if (!isDemoMode()) return;
      const nextLocale = (ev as CustomEvent<Locale>).detail;
      setAuthUser(getDemoUser());
      void import("../api/demoSandbox.js").then(({ refreshDemoStarterForLocale }) => {
        if (!isDemoMode()) return;
        const refreshed = refreshDemoStarterForLocale(nextLocale);
        if (!refreshed) return;
        syncServerVersion(refreshed.board);
        boardRef.current = refreshed.board;
        setBoardSilent(refreshed.board);
        useBoardStore.getState().setBoards(refreshed.boards);
        onInitBoardViewport(refreshed.board, { forceIfUnmoved: true });
      });
    };
    window.addEventListener(LOCALE_CHANGED_EVENT, onLocaleChanged);
    return () => window.removeEventListener(LOCALE_CHANGED_EVENT, onLocaleChanged);
  }, [boardRef, onInitBoardViewport, syncServerVersion]);

  return {
    authState: auth.authState,
    authUser: auth.authUser,
    isDemo: auth.isDemo,
    bootPending: auth.bootPending,
    bootstrapSeed: auth.bootstrapSeed,
    isOffline: sync.isOffline,
    isOfflineRef: sync.isOfflineRef,
    boards: sync.boards,
    board: sync.board,
    boardRef: sync.boardRef,
    saveState: sync.saveState,
    conflictRemoteBoard: sync.conflictRemoteBoard,
    conflictBaseBoard: sync.conflictBaseBoard,
    canUndo: sync.canUndo,
    canRedo: sync.canRedo,
    flushSave: sync.flushSave,
    probeSession: auth.probeSession,
    handleLoginSuccess: auth.handleLoginSuccess,
    handleEnterDemo: auth.handleEnterDemo,
    handleResetDemo: auth.handleResetDemo,
    handleLogout: auth.handleLogout,
    mutateBoard: sync.mutateBoard,
    handleUndo: sync.handleUndo,
    handleRedo: sync.handleRedo,
    handleResolveConflictLoadRemote: sync.handleResolveConflictLoadRemote,
    handleResolveConflictForceLocal: sync.handleResolveConflictForceLocal,
    handleResolveConflictMergeLocal: sync.handleResolveConflictMergeLocal,
    handleSelectBoard: crud.handleSelectBoard,
    handleCreateBoard: crud.handleCreateBoard,
    handleRenameBoard: crud.handleRenameBoard,
    handleToggleArchive: crud.handleToggleArchive,
    handleDeleteBoard: crud.handleDeleteBoard,
    handleApplyRestoredBoard: crud.handleApplyRestoredBoard,
    handleReorderBoards: crud.handleReorderBoards,
    handleDuplicateBoard: crud.handleDuplicateBoard,
    handleExportBoardJson: crud.handleExportBoardJson,
    handleExportWorkspaceZip: crud.handleExportWorkspaceZip,
    handleImportBoardJson: crud.handleImportBoardJson,
    handleTransferCards: crud.handleTransferCards,
    handleJumpToSearchHit: crud.handleJumpToSearchHit,
    handleQuickToggleDoneFromPalette: crud.handleQuickToggleDoneFromPalette,
  };
}
