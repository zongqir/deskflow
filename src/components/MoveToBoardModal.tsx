import React, { useEffect, useState } from "react";
import { ArrowRightLeft, ChevronRight, LayoutGrid, X } from "lucide-react";
import type { BoardSummary } from "../../shared/types.js";
import { useDialogFocus } from "../hooks/useDialogFocus.js";
import { usePresenceExiting } from "../hooks/useAnimatedMount.js";

export interface MoveToBoardModalProps {
  nodeIds: string[];
  activeBoardId: string | null;
  boards: BoardSummary[];
  onMove: (nodeIds: string[], targetBoardId: string) => Promise<void>;
  onClose: () => void;
}

export const MoveToBoardModal: React.FC<MoveToBoardModalProps> = ({
  nodeIds,
  activeBoardId,
  boards,
  onMove,
  onClose,
}) => {
  const [busyId, setBusyId] = useState<string | null>(null);
  const exiting = usePresenceExiting();
  const modalRef = useDialogFocus<HTMLDivElement>(true);

  useEffect(() => {
    if (exiting) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [exiting, onClose]);

  const targets = boards.filter((b) => b.id !== activeBoardId && !b.archived);
  const archivedTargets = boards.filter((b) => b.id !== activeBoardId && b.archived);
  const allTargets = [...targets, ...archivedTargets];

  const handlePick = async (targetId: string) => {
    if (busyId) return;
    setBusyId(targetId);
    try {
      await onMove(nodeIds, targetId);
      onClose();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className="df-modal-scrim"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onClose}
    >
      <div
        ref={modalRef}
        className="df-help-panel df-history-modal"
        data-testid="move-to-board-modal"
        role="dialog"
        aria-modal="true"
        aria-label="移至其他盘面"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="df-help-head">
          <div className="df-history-title-wrap">
            <ArrowRightLeft size={15} strokeWidth={2} />
            <span className="df-help-title">移至其他盘 · {nodeIds.length} 张卡片</span>
          </div>
          <button
            type="button"
            className="df-icon-btn"
            aria-label="关闭"
            onClick={onClose}
          >
            <X size={14} strokeWidth={1.85} />
          </button>
        </div>

        <div className="df-history-body">
          {allTargets.length === 0 ? (
            <div className="df-history-empty">当前没有其他目标盘面</div>
          ) : (
            <div className="df-history-list">
              {allTargets.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  className="df-move-row"
                  data-testid="move-board-pick-btn"
                  disabled={Boolean(busyId)}
                  onClick={() => void handlePick(b.id)}
                >
                  <div className="df-history-meta">
                    <div className="df-history-line">
                      <LayoutGrid size={13} strokeWidth={1.85} />
                      <span className="df-history-time">{b.name}</span>
                      {b.archived && <span className="df-history-reason">已归档</span>}
                    </div>
                    <div className="df-history-sub">{b.cardCount} 张活跃卡片</div>
                  </div>
                  <span className="df-move-row-end">
                    <span>{busyId === b.id ? "移动中…" : "移入"}</span>
                    <ChevronRight size={13.5} strokeWidth={1.9} />
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
