import React from "react";
import { Archive, ArchiveRestore, ArrowUpRight, Copy, CopyPlus, Download, Edit3, History, MoreHorizontal, Trash2 } from "lucide-react";
import type { BoardSummary } from "../../shared/types.js";
import { joinList } from "../../shared/i18n/index.js";
import { useI18n } from "../hooks/useLocale.js";
import { isImeComposing } from "../utils/ime.js";

export interface BoardDrawerRowProps {
  board: BoardSummary;
  isActive: boolean;
  isOffline: boolean;
  canDelete: boolean;
  canDrag: boolean;
  isEditing: boolean;
  renameVal: string;
  isMenuOpen: boolean;
  isConfirmDelete: boolean;
  isDragOver: boolean;
  onRenameValChange: (val: string) => void;
  onStartRename: (b: BoardSummary) => void;
  onCommitRename: (id: string) => void;
  onCancelRename: () => void;
  onToggleMenu: (id: string) => void;
  onArmDelete: (id: string) => void;
  onConfirmDelete: (id: string) => void;
  onClickRow: (b: BoardSummary) => void;
  onCopyBoardMarkdown: (id: string) => void;
  onToggleArchive: (id: string, archived: boolean) => void;
  onDuplicateBoard?: (id: string) => void;
  onInsertPortalBoard?: (b: BoardSummary) => void;
  onExportBoardJson?: (id: string) => void;
  onOpenHistory?: (id: string, name: string) => void;
  onDragStart: (e: React.DragEvent, id: string) => void;
  onDragOver: (e: React.DragEvent, b: BoardSummary) => void;
  onDragLeave: (id: string) => void;
  onDrop: (e: React.DragEvent, id: string) => void;
  onDragEnd: () => void;
  onCloseDrawer: () => void;
  onCloseMenu: () => void;
}

export const BoardDrawerRow: React.FC<BoardDrawerRowProps> = ({
  board: b,
  isActive,
  isOffline,
  canDelete,
  canDrag,
  isEditing,
  renameVal,
  isMenuOpen,
  isConfirmDelete,
  isDragOver,
  onRenameValChange,
  onStartRename,
  onCommitRename,
  onCancelRename,
  onToggleMenu,
  onArmDelete,
  onConfirmDelete,
  onClickRow,
  onCopyBoardMarkdown,
  onToggleArchive,
  onDuplicateBoard,
  onInsertPortalBoard,
  onExportBoardJson,
  onOpenHistory,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onDragEnd,
  onCloseDrawer,
  onCloseMenu,
}) => {
  const { locale, t } = useI18n();
  return (
  <div
    data-board-id={b.id}
    draggable={canDrag}
    onDragStart={(e) => onDragStart(e, b.id)}
    onDragOver={(e) => onDragOver(e, b)}
    onDragLeave={() => onDragLeave(b.id)}
    onDrop={(e) => onDrop(e, b.id)}
    onDragEnd={onDragEnd}
    className={`df-board-row${isActive ? " active" : ""}${isMenuOpen ? " menu-open" : ""}${isDragOver ? " is-drag-over" : ""}`}
    onClick={() => onClickRow(b)}
  >
    <div className="df-board-main">
      {isEditing ? (
        <input
          className="df-board-rename"
          autoFocus
          value={renameVal}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => onRenameValChange(e.target.value)}
          onBlur={() => onCommitRename(b.id)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (isImeComposing(e)) return;
            if (e.key === "Enter") onCommitRename(b.id);
            if (e.key === "Escape") onCancelRename();
          }}
        />
      ) : (
        <div className="df-board-title-row">
          <div className="df-board-name">{b.name}</div>
          {b.cardCount > 0 && <span className="df-board-count">{b.cardCount}</span>}
        </div>
      )}
      {(b.cardCount === 0 || b.urgentCount > 0 || b.coreCount > 0 || (b.backlinkCount ?? 0) > 0) && (
        <div className="df-board-meta">
          {b.cardCount === 0 ? (
            <span className="df-board-stat">{t("drawer.rowEmpty")}</span>
          ) : (
            <>
              {b.urgentCount > 0 && (
                <span className="df-board-stat df-board-urgent">{t("drawer.rowUrgent", { count: b.urgentCount })}</span>
              )}
              {b.coreCount > 0 && <span className="df-board-stat">{t("drawer.rowCore", { count: b.coreCount })}</span>}
            </>
          )}
          {(b.backlinkCount ?? 0) > 0 && (
            <span className="df-board-stat df-board-backlink">
              {t("drawer.rowReferencedBy", { count: b.referencedBy?.length ?? 1 })}
            </span>
          )}
        </div>
      )}
    </div>

    {!isEditing && (
      <>
        <button
          type="button"
          className="df-board-more-btn"
          aria-label={t("drawer.rowMoreAria", { name: b.name })}
          aria-expanded={isMenuOpen}
          onClick={(e) => {
            e.stopPropagation();
            onToggleMenu(b.id);
          }}
        >
          <MoreHorizontal size={14} strokeWidth={1.9} />
        </button>

        <div className="df-board-acts" onClick={(e) => e.stopPropagation()}>
          {isConfirmDelete ? (
            <button
              type="button"
              className="df-board-confirm-del"
              data-testid="board-confirm-delete-btn"
              title={
                (b.backlinkCount ?? 0) > 0
                  ? t("drawer.rowDeleteBacklinkTip", {
                      boards: joinList((b.referencedBy ?? []).map((g) => g.boardName), locale),
                      count: b.backlinkCount ?? 0,
                    })
                  : t("drawer.rowDeleteConfirmTip")
              }
              onClick={() => onConfirmDelete(b.id)}
            >
              {(b.backlinkCount ?? 0) > 0
                ? t("drawer.rowDeleteBacklinkConfirm", { count: b.backlinkCount ?? 0 })
                : t("drawer.rowDeleteConfirm")}
            </button>
          ) : (
            <>
              {!isActive && onInsertPortalBoard && (
                <button
                  type="button"
                  className="df-board-act"
                  data-testid="board-insert-portal-btn"
                  title={t("drawer.rowInsertPortalTip")}
                  aria-label={t("drawer.rowInsertPortalAria")}
                  onClick={() => {
                    onCloseMenu();
                    onCloseDrawer();
                    onInsertPortalBoard(b);
                  }}
                >
                  <ArrowUpRight size={13} strokeWidth={2} />
                </button>
              )}
              {!isOffline && onDuplicateBoard && (
                <button
                  type="button"
                  className="df-board-act"
                  data-testid="board-duplicate-btn"
                  title={t("drawer.rowDuplicate")}
                  aria-label={t("drawer.rowDuplicate")}
                  onClick={() => {
                    onCloseMenu();
                    onCloseDrawer();
                    onDuplicateBoard(b.id);
                  }}
                >
                  <CopyPlus size={13} strokeWidth={1.8} />
                </button>
              )}
              {onExportBoardJson && (
                <button
                  type="button"
                  className="df-board-act"
                  data-testid="board-export-json-btn"
                  title={t("drawer.rowExportJson")}
                  aria-label={t("drawer.rowExportJson")}
                  onClick={() => {
                    onCloseMenu();
                    onExportBoardJson(b.id);
                  }}
                >
                  <Download size={13} strokeWidth={1.8} />
                </button>
              )}
              <button
                type="button"
                className="df-board-act"
                title={t("drawer.rowCopyMdTip")}
                aria-label={t("drawer.rowCopyMdAria")}
                onClick={() => {
                  onCloseMenu();
                  onCopyBoardMarkdown(b.id);
                }}
              >
                <Copy size={13} strokeWidth={1.8} />
              </button>
              {!isOffline && onOpenHistory && (
                <button
                  type="button"
                  className="df-board-act"
                  data-testid="board-history-btn"
                  title={t("drawer.rowHistory")}
                  aria-label={t("drawer.rowHistory")}
                  onClick={() => {
                    onCloseMenu();
                    onCloseDrawer();
                    onOpenHistory(b.id, b.name);
                  }}
                >
                  <History size={13} strokeWidth={1.8} />
                </button>
              )}
              <button
                type="button"
                className="df-board-act"
                title={t("drawer.rowRename")}
                aria-label={t("drawer.rowRenameAria")}
                onClick={() => onStartRename(b)}
              >
                <Edit3 size={13} strokeWidth={1.8} />
              </button>
              <button
                type="button"
                className="df-board-act"
                title={b.archived ? t("drawer.rowUnarchive") : t("drawer.rowArchive")}
                aria-label={b.archived ? t("drawer.rowUnarchive") : t("drawer.rowArchive")}
                onClick={() => {
                  onCloseMenu();
                  onToggleArchive(b.id, !b.archived);
                }}
              >
                {b.archived ? (
                  <ArchiveRestore size={13} strokeWidth={1.8} />
                ) : (
                  <Archive size={13} strokeWidth={1.8} />
                )}
              </button>
              {canDelete && (
                <button
                  type="button"
                  className="df-board-act danger"
                  title={t("drawer.rowDeleteTip")}
                  aria-label={t("drawer.rowDeleteAria")}
                  onClick={() => onArmDelete(b.id)}
                >
                  <Trash2 size={13} strokeWidth={1.8} />
                </button>
              )}
            </>
          )}
        </div>
      </>
    )}
  </div>
  );
};
