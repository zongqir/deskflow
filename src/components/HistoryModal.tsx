import React, { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, History, RotateCcw, X } from "lucide-react";
import type { Board, BoardSummary } from "../../shared/types.js";
import { api, type BoardSnapshotMeta } from "../api/client.js";
import { t as translate, type MessageKey } from "../../shared/i18n/index.js";
import { useDialogFocus } from "../hooks/useDialogFocus.js";
import { useI18n } from "../hooks/useLocale.js";
import { usePresenceExiting } from "../hooks/useAnimatedMount.js";

export interface HistoryModalProps {
  boardId: string;
  boardName: string;
  currentBoard?: Board | null;
  onClose: () => void;
  onRestored: (board: Board, summary: BoardSummary, rev: number) => void;
}

interface SnapshotDiffEntry {
  key: string;
  tag: string;
  kind: "added" | "edited" | "moved" | "deleted";
  text: string;
}

interface SnapshotDiffSummary {
  headline: string;
  rows: SnapshotDiffEntry[];
}

const REASON_KEYS: Record<string, MessageKey> = {
  auto: "history.reasonAuto",
  force_overwrite: "history.reasonOverwrite",
  pre_restore: "history.reasonRestore",
  pre_delete: "history.reasonDelete",
};

function formatSnapshotTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function computeRestoreDiff(liveBoard: Board, snapBoard: Board): Promise<SnapshotDiffSummary> {
  const { captureSemanticSnapshot, computeSemanticDiff } = await import("../domain/aiDiff.js");
  const curSnap = captureSemanticSnapshot(liveBoard);
  const diff = computeSemanticDiff(curSnap, snapBoard);
  const rows: SnapshotDiffEntry[] = [];
  let restoreCount = 0;
  let editCount = 0;
  let removeCount = 0;

  for (const entry of diff.entries) {
    if (entry.kind === "added") {
      restoreCount += 1;
      rows.push({
        key: `a:${entry.nodeId}:${rows.length}`,
        tag: translate("history.tagRestore"),
        kind: "added",
        text: entry.detail.replace(/^added \[[^\]]+\]\s*\([^)]*\):\s*/, ""),
      });
    } else if (entry.kind === "deleted") {
      removeCount += 1;
      rows.push({
        key: `d:${entry.nodeId}:${rows.length}`,
        tag: translate("history.tagRemove"),
        kind: "deleted",
        text: entry.detail.replace(/^deleted \[[^\]]+\]\s*\((.*)\)$/, "$1"),
      });
    } else if (entry.kind === "moved") {
      editCount += 1;
      rows.push({
        key: `m:${entry.nodeId}:${rows.length}`,
        tag: translate("history.tagMoveBack"),
        kind: "moved",
        text: curSnap.nodes[entry.nodeId]?.title || entry.nodeId,
      });
    } else {
      editCount += 1;
      rows.push({
        key: `e:${entry.nodeId}:${rows.length}`,
        tag: translate("history.tagRevert"),
        kind: "edited",
        text: curSnap.nodes[entry.nodeId]?.title || entry.detail,
      });
    }
  }

  const parts: string[] = [];
  if (restoreCount > 0) parts.push(translate("history.statRestore", { count: restoreCount }));
  if (editCount > 0) parts.push(translate("history.statRevert", { count: editCount }));
  if (removeCount > 0) parts.push(translate("history.statRemove", { count: removeCount }));
  if (diff.edgeChanges.length > 0) parts.push(translate("history.statEdges", { count: diff.edgeChanges.length }));
  if (liveBoard.name !== snapBoard.name) parts.push(translate("history.statRename", { name: snapBoard.name }));

  return {
    headline:
      parts.length > 0
        ? translate("history.diffHeadline", { parts: parts.join(" · ") })
        : translate("history.diffNone"),
    rows,
  };
}

export const HistoryModal: React.FC<HistoryModalProps> = ({
  boardId,
  boardName,
  currentBoard = null,
  onClose,
  onRestored,
}) => {
  const { t } = useI18n();
  const [snapshots, setSnapshots] = useState<BoardSnapshotMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [expandedSnapId, setExpandedSnapId] = useState<string | null>(null);
  const [diffLoadingId, setDiffLoadingId] = useState<string | null>(null);
  const [diffBySnap, setDiffBySnap] = useState<Record<string, SnapshotDiffSummary>>({});
  const [liveBoardCache, setLiveBoardCache] = useState<Board | null>(
    currentBoard && currentBoard.id === boardId ? currentBoard : null
  );
  const [error, setError] = useState<string | null>(null);
  const modalRef = useDialogFocus<HTMLDivElement>(true);

  useEffect(() => {
    setLiveBoardCache(currentBoard && currentBoard.id === boardId ? currentBoard : null);
    setExpandedSnapId(null);
    setDiffBySnap({});
  }, [boardId, currentBoard]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .listBoardSnapshots(boardId)
      .then((res) => {
        if (!cancelled) setSnapshots(res.snapshots ?? []);
      })
      .catch(() => {
        if (!cancelled) setError(translate("history.errLoad"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [boardId]);

  const exiting = usePresenceExiting();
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

  const handleToggleDiff = async (snap: BoardSnapshotMeta) => {
    if (expandedSnapId === snap.id) {
      setExpandedSnapId(null);
      return;
    }
    setExpandedSnapId(snap.id);
    if (diffBySnap[snap.id] || diffLoadingId === snap.id) return;
    setDiffLoadingId(snap.id);
    setError(null);
    try {
      const live = liveBoardCache ?? (await api.getBoard(boardId));
      if (!liveBoardCache) setLiveBoardCache(live);
      const { board: snapBoard } = await api.getBoardSnapshot(boardId, snap.id);
      const summary = await computeRestoreDiff(live, snapBoard);
      setDiffBySnap((prev) => ({ ...prev, [snap.id]: summary }));
    } catch {
      setError(t("history.errDiff"));
      setExpandedSnapId(null);
    } finally {
      setDiffLoadingId(null);
    }
  };

  const handleRestore = async (snap: BoardSnapshotMeta) => {
    if (restoringId) return;
    setRestoringId(snap.id);
    setError(null);
    try {
      const res = await api.restoreBoardSnapshot(boardId, snap.id);
      onRestored(res.board, res.summary, snap.rev);
      onClose();
    } catch {
      setError(t("history.errRestore"));
    } finally {
      setRestoringId(null);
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
        data-testid="history-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("history.aria")}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="df-help-head">
          <div className="df-history-title-wrap">
            <History size={15} strokeWidth={2} />
            <span className="df-help-title">{t("history.title", { name: boardName })}</span>
          </div>
          <button
            type="button"
            className="df-icon-btn"
            aria-label={t("history.closeAria")}
            onClick={onClose}
          >
            <X size={14} strokeWidth={1.85} />
          </button>
        </div>

        <div className="df-history-body">
          {error && <div className="df-history-error">{error}</div>}
          {loading ? (
            <div className="df-history-empty">{t("common.loading")}</div>
          ) : snapshots.length === 0 ? (
            <div className="df-history-empty" data-testid="history-empty">
              {t("history.empty")}
            </div>
          ) : (
            <div className="df-history-list">
              {snapshots.map((snap) => {
                const isOpen = expandedSnapId === snap.id;
                const diff = diffBySnap[snap.id];
                const isDiffLoading = diffLoadingId === snap.id;
                const reasonKey = REASON_KEYS[snap.reason];
                return (
                  <div key={snap.id} className="df-history-item" data-testid="history-snapshot-row">
                    <div className="df-history-row">
                      <div className="df-history-meta">
                        <div className="df-history-line">
                          <span className="df-history-time">{formatSnapshotTime(snap.createdAt)}</span>
                          <span className="df-history-rev">v{snap.rev}</span>
                          <span className="df-history-reason">
                            {reasonKey ? t(reasonKey) : snap.reason}
                          </span>
                        </div>
                        <div className="df-history-sub">
                          {t("history.rowSub", { name: snap.name, count: snap.cardCount })}
                        </div>
                      </div>
                      <div className="df-history-actions">
                        <button
                          type="button"
                          className="df-history-restore-btn ghost"
                          data-testid="snapshot-diff-btn"
                          aria-expanded={isOpen}
                          disabled={Boolean(restoringId)}
                          onClick={() => void handleToggleDiff(snap)}
                        >
                          <span>{t("history.compare")}</span>
                          {isOpen ? <ChevronUp size={11.5} /> : <ChevronDown size={11.5} />}
                        </button>
                        <button
                          type="button"
                          className="df-history-restore-btn"
                          data-testid="snapshot-restore-btn"
                          disabled={Boolean(restoringId)}
                          onClick={() => void handleRestore(snap)}
                        >
                          <RotateCcw size={12} strokeWidth={2} />
                          <span>{restoringId === snap.id ? t("history.restoring") : t("common.restore")}</span>
                        </button>
                      </div>
                    </div>
                    {isOpen && (
                      <div className="df-history-diff" data-testid="snapshot-diff-panel">
                        {isDiffLoading ? (
                          <div className="df-conflict-diff-more">{t("history.comparing")}</div>
                        ) : diff ? (
                          <>
                            <div className="df-history-diff-head">{diff.headline}</div>
                            {diff.rows.slice(0, 10).map((row) => (
                              <div key={row.key} className="df-conflict-diff-row">
                                <span className={`df-conflict-tag is-${row.kind}`}>{row.tag}</span>
                                <span className="df-conflict-diff-text">{row.text}</span>
                              </div>
                            ))}
                            {diff.rows.length > 10 && (
                              <div className="df-conflict-diff-more">
                                {t("history.moreChanges", { count: diff.rows.length - 10 })}
                              </div>
                            )}
                          </>
                        ) : null}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
