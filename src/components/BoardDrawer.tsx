import React, { useEffect, useRef, useState } from "react";
import { Download, ExternalLink, HelpCircle, KeyRound, LogIn, LogOut, Plus, RotateCcw, Search, Sparkles, Upload, X } from "lucide-react";
import type { Board, BoardSummary } from "../../shared/types.js";
import type { AuthUserInfo } from "../api/client.js";
import { isStandaloneDemo, PUBLIC_REPO_URL } from "../api/demoState.js";
import { useDialogFocus } from "../hooks/useDialogFocus.js";
import { usePresenceExiting } from "../hooks/useAnimatedMount.js";
import { useSheetSwipeDismiss } from "../hooks/useSheetSwipeDismiss.js";
import { useI18n } from "../hooks/useLocale.js";
import { BoardDrawerRow } from "./BoardDrawerRow.js";
import { BoardDrawerTrash } from "./BoardDrawerTrash.js";

interface BoardDrawerProps {
  open: boolean;
  isMobile?: boolean;
  isOffline?: boolean;
  isDemo?: boolean;
  boards: BoardSummary[];
  activeBoardId: string | null;
  authUser: AuthUserInfo | null;
  onClose: () => void;
  onSelectBoard: (id: string) => void;
  onCreateBoard: () => void;
  onOpenAiCompose?: () => void;
  onRenameBoard: (id: string, name: string) => void;
  onCopyBoardMarkdown: (id: string) => void;
  onToggleArchive: (id: string, archived: boolean) => void;
  onDeleteBoard: (id: string) => void;
  onReorderBoards?: (order: string[]) => void;
  onDuplicateBoard?: (id: string) => void;
  onInsertPortalBoard?: (b: BoardSummary) => void;
  onExportBoardJson?: (id: string) => void;
  onExportWorkspaceZip?: () => void;
  onImportBoardJson?: (file: File) => void;
  onOpenHistory?: (id: string, name: string) => void;
  onRestoreTrash?: (board: Board, summary: BoardSummary) => void;
  onResetDemo?: () => void;
  onOpenShortcuts: () => void;
  onOpenTokens?: () => void;
  onLogout: () => void;
}

export const BoardDrawer: React.FC<BoardDrawerProps> = ({
  open,
  isMobile = false,
  isOffline = false,
  isDemo = false,
  boards,
  activeBoardId,
  authUser,
  onClose,
  onSelectBoard,
  onCreateBoard,
  onOpenAiCompose,
  onRenameBoard,
  onCopyBoardMarkdown,
  onToggleArchive,
  onDeleteBoard,
  onReorderBoards,
  onDuplicateBoard,
  onInsertPortalBoard,
  onExportBoardJson,
  onExportWorkspaceZip,
  onImportBoardJson,
  onOpenHistory,
  onRestoreTrash,
  onResetDemo,
  onOpenShortcuts,
  onOpenTokens,
  onLogout,
}) => {
  const { t } = useI18n();
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameVal, setRenameVal] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [menuRowId, setMenuRowId] = useState<string | null>(null);
  const [boardFilter, setBoardFilter] = useState("");
  const [dragBoardId, setDragBoardId] = useState<string | null>(null);
  const [dragOverBoardId, setDragOverBoardId] = useState<string | null>(null);
  const confirmTimerRef = useRef<number | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const scrimRef = useRef<HTMLDivElement | null>(null);
  const drawerRef = useDialogFocus<HTMLElement>(open);
  const exiting = usePresenceExiting();
  const bindDrawerSwipe = useSheetSwipeDismiss({
    enabled: isMobile && open && !exiting,
    direction: "left",
    panelRef: drawerRef,
    scrimRef,
    onDismiss: onClose,
  });

  useEffect(() => {
    if (!open) {
      setConfirmDeleteId(null);
      setRenamingId(null);
      setMenuRowId(null);
      setBoardFilter("");
    }
  }, [open]);

  useEffect(() => {
    return () => {
      if (confirmTimerRef.current) window.clearTimeout(confirmTimerRef.current);
    };
  }, []);

  if (!open) return null;

  const armDeleteConfirm = (id: string) => {
    if (confirmTimerRef.current) window.clearTimeout(confirmTimerRef.current);
    setMenuRowId(id);
    setConfirmDeleteId(id);
    confirmTimerRef.current = window.setTimeout(() => {
      setConfirmDeleteId((cur) => (cur === id ? null : cur));
    }, 3500);
  };

  const filterNorm = boardFilter.trim().toLowerCase();
  const visibleBoards = filterNorm
    ? boards.filter((b) => b.name.toLowerCase().includes(filterNorm))
    : boards;
  const activeBoards = visibleBoards.filter((b) => !b.archived);
  const archivedBoards = visibleBoards.filter((b) => b.archived);

  const startRename = (b: BoardSummary) => {
    setMenuRowId(null);
    setConfirmDeleteId(null);
    setRenamingId(b.id);
    setRenameVal(b.name);
  };

  const commitRename = (id: string) => {
    const clean = renameVal.trim();
    if (clean) onRenameBoard(id, clean);
    setRenamingId(null);
  };

  const handleDropReorder = (targetId: string) => {
    const srcId = dragBoardId;
    setDragBoardId(null);
    setDragOverBoardId(null);
    if (!srcId || srcId === targetId || !onReorderBoards) return;
    const ids = boards.map((b) => b.id);
    const fromIdx = ids.indexOf(srcId);
    const toIdx = ids.indexOf(targetId);
    if (fromIdx < 0 || toIdx < 0) return;
    ids.splice(fromIdx, 1);
    ids.splice(toIdx, 0, srcId);
    onReorderBoards(ids);
  };

  const renderRow = (b: BoardSummary) => {
    const isEditing = renamingId === b.id;
    const isMenuOpen = menuRowId === b.id || confirmDeleteId === b.id;
    const canDrag = !isMobile && !isEditing && !isOffline && !b.archived && activeBoards.length > 1 && Boolean(onReorderBoards);
    return (
      <BoardDrawerRow
        key={b.id}
        board={b}
        isActive={b.id === activeBoardId}
        isOffline={isOffline}
        canDelete={boards.length > 1}
        canDrag={canDrag}
        isEditing={isEditing}
        renameVal={renameVal}
        isMenuOpen={isMenuOpen}
        isConfirmDelete={confirmDeleteId === b.id}
        isDragOver={dragOverBoardId === b.id}
        onRenameValChange={setRenameVal}
        onStartRename={startRename}
        onCommitRename={commitRename}
        onCancelRename={() => setRenamingId(null)}
        onToggleMenu={(id) => {
          setConfirmDeleteId(null);
          setMenuRowId((cur) => (cur === id ? null : id));
        }}
        onArmDelete={armDeleteConfirm}
        onConfirmDelete={(id) => {
          setConfirmDeleteId(null);
          setMenuRowId(null);
          onDeleteBoard(id);
        }}
        onClickRow={(row) => {
          if (isEditing) return;
          if ((menuRowId && menuRowId !== row.id) || isMenuOpen) {
            setMenuRowId(null);
            setConfirmDeleteId(null);
            return;
          }
          onSelectBoard(row.id);
          onClose();
        }}
        onCopyBoardMarkdown={onCopyBoardMarkdown}
        onToggleArchive={onToggleArchive}
        onDuplicateBoard={onDuplicateBoard}
        onInsertPortalBoard={onInsertPortalBoard}
        onExportBoardJson={onExportBoardJson}
        onOpenHistory={onOpenHistory}
        onDragStart={(e, id) => {
          if (!canDrag) return;
          setDragBoardId(id);
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", id);
        }}
        onDragOver={(e, target) => {
          if (!dragBoardId || dragBoardId === target.id || target.archived) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          if (dragOverBoardId !== target.id) setDragOverBoardId(target.id);
        }}
        onDragLeave={(id) => {
          if (dragOverBoardId === id) setDragOverBoardId(null);
        }}
        onDrop={(e, id) => {
          e.preventDefault();
          handleDropReorder(id);
        }}
        onDragEnd={() => {
          setDragBoardId(null);
          setDragOverBoardId(null);
        }}
        onCloseDrawer={onClose}
        onCloseMenu={() => setMenuRowId(null)}
      />
    );
  };

  const drawerSwipeProps = bindDrawerSwipe();
  return (
    <>
      <div ref={scrimRef} className="df-drawer-scrim" onClick={onClose} />
      <aside
        ref={drawerRef}
        className="df-drawer"
        data-testid="board-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={t("drawer.aria")}
        tabIndex={-1}
        {...drawerSwipeProps}
        onPointerDown={(e) => {
          e.stopPropagation();
          drawerSwipeProps.onPointerDown?.(e);
        }}
        onClick={() => {
          if (menuRowId || confirmDeleteId) {
            setMenuRowId(null);
            setConfirmDeleteId(null);
          }
        }}
      >
        <div className="df-drawer-head">
          <div className="df-drawer-brand">
            <span className="df-drawer-title">DeskFlow</span>
            <span className="df-drawer-sub">{isDemo ? (isStandaloneDemo() ? t("drawer.subLocal") : t("drawer.subSandbox")) : t("drawer.subBoards")}</span>
          </div>
          <div className="df-drawer-head-acts">
            {!isOffline && !isDemo && onExportWorkspaceZip && (
              <button
                type="button"
                className="df-icon-btn df-drawer-close"
                data-testid="drawer-export-all-btn"
                title={t("drawer.exportAllTip")}
                aria-label={t("drawer.exportAllTip")}
                onClick={onExportWorkspaceZip}
              >
                <Download size={13.5} strokeWidth={1.85} />
              </button>
            )}
            {!isOffline && onImportBoardJson && (
              <>
                <input
                  ref={importInputRef}
                  type="file"
                  accept={isDemo ? ".json,application/json" : ".json,.zip,application/json,application/zip"}
                  style={{ display: "none" }}
                  data-testid="drawer-import-input"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (file) {
                      onImportBoardJson(file);
                      onClose();
                    }
                  }}
                />
                <button
                  type="button"
                  className="df-icon-btn df-drawer-close"
                  data-testid="drawer-import-btn"
                  title={isDemo ? t("drawer.importDemoTip") : t("drawer.importFullTip")}
                  aria-label={isDemo ? t("drawer.importDemoTip") : t("drawer.importFullTip")}
                  onClick={() => importInputRef.current?.click()}
                >
                  <Upload size={13.5} strokeWidth={1.85} />
                </button>
              </>
            )}
            <button type="button" className="df-icon-btn df-drawer-close" aria-label={t("drawer.closeAria")} onClick={onClose}>
              <X size={14} strokeWidth={1.85} />
            </button>
          </div>
        </div>

        <div className="df-drawer-create-row">
          <button
            type="button"
            className="df-new-board-btn"
            onClick={() => {
              onCreateBoard();
              onClose();
            }}
          >
            <Plus size={14} strokeWidth={1.9} />
            <span>{onOpenAiCompose ? t("drawer.newShort") : t("drawer.newBoard")}</span>
          </button>
          {onOpenAiCompose && (
            <button
              type="button"
              className="df-new-board-btn is-ai"
              data-testid="drawer-ai-compose-btn"
              onClick={() => {
                onClose();
                onOpenAiCompose();
              }}
            >
              <Sparkles size={13.5} strokeWidth={1.9} />
              <span>{t("drawer.aiNewBoard")}</span>
            </button>
          )}
        </div>

        {boards.length >= 6 && (
          <div className="df-drawer-filter-wrap">
            <Search size={12.5} strokeWidth={1.9} className="df-drawer-filter-ico" />
            <input
              type="text"
              className="df-drawer-filter-input"
              data-testid="drawer-board-filter"
              value={boardFilter}
              onChange={(e) => setBoardFilter(e.target.value)}
              placeholder={t("drawer.filterPlaceholder")}
              aria-label={t("drawer.filterAria")}
            />
            {boardFilter && (
              <button
                type="button"
                className="df-drawer-filter-clear"
                aria-label={t("drawer.clearFilter")}
                onClick={() => setBoardFilter("")}
              >
                <X size={11.5} />
              </button>
            )}
          </div>
        )}

        <div className="df-drawer-list">
          <div className="df-drawer-sec">{t("drawer.activeSection", { count: activeBoards.length })}</div>
          {activeBoards.map(renderRow)}

          {archivedBoards.length > 0 && (
            <>
              <div className="df-drawer-sec" style={{ marginTop: 10 }}>
                {t("drawer.archivedSection", { count: archivedBoards.length })}
              </div>
              {archivedBoards.map(renderRow)}
            </>
          )}

          {!isDemo && onRestoreTrash && (
            <BoardDrawerTrash
              open={open}
              isOffline={isOffline}
              refreshKey={boards.length}
              onRestored={(board, summary) => {
                onRestoreTrash(board, summary);
                onClose();
              }}
            />
          )}
        </div>

        {(authUser || !isMobile) && (
          <div className="df-drawer-foot" data-testid="drawer-footer">
            {authUser ? (
              <>
                <div
                  className="df-drawer-account"
                  data-testid="drawer-account-avatar"
                  title={authUser.id}
                  aria-label={authUser.id}
                >
                  <span className="df-drawer-avatar" aria-hidden="true">
                    {(authUser.id.trim() || authUser.label.trim() || "U").slice(0, 1).toUpperCase()}
                  </span>
                </div>
                <div className="df-drawer-foot-acts">
                  {isDemo && onResetDemo && (
                    <button
                      type="button"
                      className="df-drawer-foot-icon"
                      data-testid="drawer-demo-reset-btn"
                      title={t("demo.resetTip")}
                      aria-label={t("demo.resetTip")}
                      onClick={() => {
                        onClose();
                        onResetDemo();
                      }}
                    >
                      <RotateCcw size={13.5} strokeWidth={1.85} />
                    </button>
                  )}
                  {!isDemo && onOpenTokens && (
                    <button
                      type="button"
                      className="df-drawer-foot-icon"
                      data-testid="drawer-tokens-btn"
                      title={t("drawer.apiTokensTip")}
                      aria-label={t("drawer.apiTokensAria")}
                      onClick={() => {
                        onClose();
                        onOpenTokens();
                      }}
                    >
                      <KeyRound size={13.5} strokeWidth={1.85} />
                    </button>
                  )}
                  {!isMobile && (
                    <button
                      type="button"
                      className="df-drawer-foot-icon"
                      data-testid="drawer-shortcuts-btn"
                      title={t("drawer.shortcutsTip")}
                      aria-label={t("drawer.shortcutsAria")}
                      onClick={() => {
                        onClose();
                        onOpenShortcuts();
                      }}
                    >
                      <HelpCircle size={13.5} strokeWidth={1.85} />
                    </button>
                  )}
                  <span className="df-drawer-foot-sep" aria-hidden="true" />
                  {isDemo && isStandaloneDemo() ? (
                    <a
                      className="df-logout-btn"
                      data-testid="drawer-selfhost-link"
                      href={PUBLIC_REPO_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={t("drawer.selfHostTip")}
                    >
                      <span>{t("demo.selfHost")}</span>
                      <ExternalLink size={12.5} strokeWidth={1.85} />
                    </a>
                  ) : (
                    <button
                      type="button"
                      className="df-logout-btn"
                      data-testid="drawer-logout-btn"
                      title={isDemo ? t("demo.loginTip") : t("drawer.signOutTip")}
                      aria-label={isDemo ? t("demo.loginTip") : t("drawer.signOutTip")}
                      onClick={() => {
                        onClose();
                        onLogout();
                      }}
                    >
                      {isDemo ? <LogIn size={13} strokeWidth={1.85} /> : <LogOut size={13} strokeWidth={1.85} />}
                      <span>{isDemo ? t("demo.login") : t("drawer.signOut")}</span>
                    </button>
                  )}
                </div>
              </>
            ) : (
              <button
                type="button"
                className="df-drawer-help-btn"
                data-testid="drawer-shortcuts-btn"
                title={t("drawer.shortcutsTip")}
                onClick={() => {
                  onClose();
                  onOpenShortcuts();
                }}
              >
                <span className="df-drawer-help-left">
                  <HelpCircle size={13.5} strokeWidth={1.85} />
                  <span>{t("drawer.shortcutsLabel")}</span>
                </span>
                <kbd className="df-kbd">?</kbd>
              </button>
            )}
          </div>
        )}
      </aside>
    </>
  );
};
