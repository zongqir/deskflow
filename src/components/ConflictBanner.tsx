import React, { useMemo, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { Board } from "../../shared/types.js";
import { captureSemanticSnapshot, computeSemanticDiff } from "../domain/aiDiff.js";
import { threeWayMergeBoard, type ConflictSideChoice } from "../domain/boardMerge.js";

export interface ConflictBannerProps {
  localBoard: Board | null;
  remoteBoard: Board;
  baseBoard?: Board | null;
  onLoadRemote: () => void;
  onForceLocal: () => void;
  onMergeKeepLocal?: (choices?: Record<string, ConflictSideChoice>) => void;
}

interface DiffSummaryRow {
  key: string;
  conflictKey?: string;
  tag: string;
  kind: "added" | "edited" | "moved" | "deleted";
  text: string;
  localPreview?: string;
  remotePreview?: string;
}

export const ConflictBanner: React.FC<ConflictBannerProps> = ({
  localBoard,
  remoteBoard,
  baseBoard,
  onLoadRemote,
  onForceLocal,
  onMergeKeepLocal,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [choices, setChoices] = useState<Record<string, ConflictSideChoice>>({});

  const summary = useMemo(() => {
    if (!localBoard) {
      return { parts: [] as string[], rows: [] as DiffSummaryRow[], canMerge: false, hasThreeWay: false };
    }

    if (baseBoard && baseBoard.id === localBoard.id) {
      const merge = threeWayMergeBoard(baseBoard, localBoard, remoteBoard, { prefer: "local" });
      const rows: DiffSummaryRow[] = merge.conflicts.map((c, idx) => ({
        key: `c:${c.key}:${idx}`,
        conflictKey: c.key,
        tag: c.kind === "delete_edit" ? "删改冲突" : c.kind === "moved" ? "移位冲突" : "双端冲突",
        kind: c.kind === "delete_edit" ? "deleted" : c.kind === "moved" ? "moved" : "edited",
        text: `${c.title} · ${c.detail}`,
        localPreview: c.localPreview,
        remotePreview: c.remotePreview,
      }));

      const parts: string[] = [];
      if (merge.conflicts.length > 0) parts.push(`${merge.conflicts.length} 处冲突`);
      if (merge.remoteAppliedCount > 0) parts.push(`另有 ${merge.remoteAppliedCount} 处远端更新可合并`);
      return {
        parts,
        rows,
        canMerge: Boolean(onMergeKeepLocal) && (merge.remoteAppliedCount > 0 || merge.conflicts.length > 0),
        hasThreeWay: true,
      };
    }

    const localSnap = captureSemanticSnapshot(localBoard);
    const diff = computeSemanticDiff(localSnap, remoteBoard);
    let remoteOnly = 0;
    let edited = 0;
    let localOnly = 0;
    const rows: DiffSummaryRow[] = [];

    for (const entry of diff.entries) {
      if (entry.kind === "added") {
        remoteOnly += 1;
        rows.push({
          key: `a:${entry.nodeId}:${rows.length}`,
          tag: "远端新增",
          kind: "added",
          text: entry.detail.replace(/^added \[[^\]]+\]\s*\([^)]*\):\s*/, ""),
        });
      } else if (entry.kind === "deleted") {
        localOnly += 1;
        rows.push({
          key: `d:${entry.nodeId}:${rows.length}`,
          tag: "仅本端有",
          kind: "deleted",
          text: entry.detail.replace(/^deleted \[[^\]]+\]\s*\((.*)\)$/, "$1"),
        });
      } else if (entry.kind === "moved") {
        edited += 1;
        rows.push({
          key: `m:${entry.nodeId}:${rows.length}`,
          tag: "跨层移动",
          kind: "moved",
          text: localSnap.nodes[entry.nodeId]?.title || entry.nodeId,
        });
      } else {
        edited += 1;
        rows.push({
          key: `e:${entry.nodeId}:${rows.length}`,
          tag: "内容差异",
          kind: "edited",
          text: localSnap.nodes[entry.nodeId]?.title || entry.detail,
        });
      }
    }

    const parts: string[] = [];
    if (remoteOnly > 0) parts.push(`远端 +${remoteOnly}`);
    if (edited > 0) parts.push(`差异 ~${edited}`);
    if (localOnly > 0) parts.push(`本端独有 ${localOnly}`);
    if (diff.edgeChanges.length > 0) parts.push(`连线 ${diff.edgeChanges.length}`);
    if (parts.length === 0 && localBoard.name !== remoteBoard.name) {
      parts.push(`盘名变更「${remoteBoard.name}」`);
    }

    return { parts, rows, canMerge: false, hasThreeWay: false };
  }, [baseBoard, localBoard, onMergeKeepLocal, remoteBoard]);

  const previewRows = summary.rows.slice(0, 12);
  const moreCount = Math.max(0, summary.rows.length - previewRows.length);
  const pickedRemoteCount = Object.values(choices).filter((v) => v === "remote").length;

  return (
    <div
      className="df-conflict-wrap"
      data-testid="conflict-banner"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div className="df-spotlight-pill df-conflict-pill">
        <span>
          另一端已更新
          {summary.parts.length > 0 ? `（${summary.parts.join(" · ")}）` : ""}
        </span>
        {summary.rows.length > 0 && (
          <button
            type="button"
            className="df-spotlight-pill-exit df-conflict-toggle"
            data-testid="conflict-diff-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            <span>{summary.hasThreeWay ? "逐项挑选" : "差异"}</span>
            {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </button>
        )}
        {summary.canMerge && onMergeKeepLocal && (
          <button
            type="button"
            className="df-spotlight-pill-exit"
            data-testid="conflict-merge-local"
            onClick={() => onMergeKeepLocal(choices)}
          >
            {pickedRemoteCount > 0 ? "应用已选合并" : "合并保留本端"}
          </button>
        )}
        <button
          type="button"
          className="df-spotlight-pill-exit"
          data-testid="conflict-load-remote"
          onClick={onLoadRemote}
        >
          拉取最新
        </button>
        <button
          type="button"
          className="df-spotlight-pill-exit"
          data-testid="conflict-force-local"
          onClick={onForceLocal}
        >
          保留本端覆盖
        </button>
      </div>

      {expanded && previewRows.length > 0 && (
        <div className="df-conflict-diff-card" data-testid="conflict-diff-list">
          {previewRows.map((row) => {
            const side = row.conflictKey ? (choices[row.conflictKey] ?? "local") : null;
            return (
              <div key={row.key} className="df-conflict-item">
                <div className="df-conflict-diff-row">
                  <span className={`df-conflict-tag is-${row.kind}`}>{row.tag}</span>
                  <span className="df-conflict-diff-text">{row.text}</span>
                  {row.conflictKey && (
                    <div className="df-conflict-choice" role="group" aria-label="选择保留方向">
                      <button
                        type="button"
                        className={`df-conflict-choice-btn${side === "local" ? " active" : ""}`}
                        data-testid="conflict-choice-local"
                        onClick={() =>
                          setChoices((prev) => ({ ...prev, [row.conflictKey!]: "local" }))
                        }
                      >
                        留本端
                      </button>
                      <button
                        type="button"
                        className={`df-conflict-choice-btn${side === "remote" ? " active" : ""}`}
                        data-testid="conflict-choice-remote"
                        onClick={() =>
                          setChoices((prev) => ({ ...prev, [row.conflictKey!]: "remote" }))
                        }
                      >
                        用远端
                      </button>
                    </div>
                  )}
                </div>
                {(row.localPreview || row.remotePreview) && (
                  <div className="df-conflict-previews">
                    {row.localPreview && (
                      <div className={`df-conflict-prev${side === "local" ? " picked" : ""}`}>
                        <span>本端</span>
                        <span>{row.localPreview}</span>
                      </div>
                    )}
                    {row.remotePreview && (
                      <div className={`df-conflict-prev${side === "remote" ? " picked" : ""}`}>
                        <span>远端</span>
                        <span>{row.remotePreview}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {moreCount > 0 && (
            <div className="df-conflict-diff-more">还有 {moreCount} 处差异…</div>
          )}
        </div>
      )}
    </div>
  );
};
