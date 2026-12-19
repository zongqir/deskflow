import React from "react";
import { Archive, ArchiveRestore, ArrowUpRight, Copy, CopyPlus, Download, Edit3, History, MoreHorizontal, Trash2 } from "lucide-react";
import type { BoardSummary } from "../../shared/types.js";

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
}) => (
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
            <span className="df-board-stat">空白</span>
          ) : (
            <>
              {b.urgentCount > 0 && (
                <span className="df-board-stat df-board-urgent">{b.urgentCount} 临期</span>
              )}
              {b.coreCount > 0 && <span className="df-board-stat">{b.coreCount} 核心</span>}
            </>
          )}
          {(b.backlinkCount ?? 0) > 0 && (
            <span className="df-board-stat df-board-backlink">
              被 {b.referencedBy?.length ?? 1} 盘引用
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
          aria-label={`更多操作：${b.name}`}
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
                  ? `正被 ${b.referencedBy?.map((g) => g.boardName).join("、")} 的 ${b.backlinkCount} 个传送门引用；移入回收站后传送门将暂失效，恢复即可复原`
                  : "再次点击删除此盘面（14 天内可在回收站还原）"
              }
              onClick={() => onConfirmDelete(b.id)}
            >
              {(b.backlinkCount ?? 0) > 0 ? `被 ${b.backlinkCount} 处引用 · 仍删？` : "确认删除？"}
            </button>
          ) : (
            <>
              {!isActive && onInsertPortalBoard && (
                <button
                  type="button"
                  className="df-board-act"
                  data-testid="board-insert-portal-btn"
                  title="在当前画布插入此盘的活传送门"
                  aria-label="插入为当前画布传送门"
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
                  title="复制盘面副本"
                  aria-label="复制盘面副本"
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
                  title="导出 JSON 备份"
                  aria-label="导出 JSON 备份"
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
                title="复制完整 Markdown（含正文、清单、连线与归档日志）"
                aria-label="复制完整 Markdown"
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
                  title="历史快照"
                  aria-label="历史快照"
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
                title="重命名"
                aria-label="重命名盘面"
                onClick={() => onStartRename(b)}
              >
                <Edit3 size={13} strokeWidth={1.8} />
              </button>
              <button
                type="button"
                className="df-board-act"
                title={b.archived ? "恢复到活跃盘面" : "静默归档"}
                aria-label={b.archived ? "恢复到活跃盘面" : "静默归档"}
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
                  title="删除盘面（需二次点击确认）"
                  aria-label="删除盘面"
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
