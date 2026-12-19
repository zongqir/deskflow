import React, { useEffect, useState } from "react";
import { ArrowRightLeft, ChevronRight, LayoutGrid, X } from "lucide-react";
import type { BoardSummary } from "../../shared/types.js";
import { useDialogFocus } from "../hooks/useDialogFocus.js";
import { useI18n } from "../hooks/useLocale.js";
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
  const { t } = useI18n();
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
        aria-label={t("move.aria")}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="df-help-head">
          <div className="df-history-title-wrap">
            <ArrowRightLeft size={15} strokeWidth={2} />
            <span className="df-help-title">{t("move.title", { count: nodeIds.length })}</span>
          </div>
          <button
            type="button"
            className="df-icon-btn"
            aria-label={t("common.close")}
            onClick={onClose}
          >
            <X size={14} strokeWidth={1.85} />
          </button>
        </div>

        <div className="df-history-body">
          {allTargets.length === 0 ? (
            <div className="df-history-empty">{t("move.empty")}</div>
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
                      {b.archived && <span className="df-history-reason">{t("common.archived")}</span>}
                    </div>
                    <div className="df-history-sub">{t("common.activeCardCount", { count: b.cardCount })}</div>
                  </div>
                  <span className="df-move-row-end">
                    <span>{busyId === b.id ? t("move.moving") : t("move.confirm")}</span>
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
