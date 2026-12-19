import React, { useEffect, useState } from "react";
import { Check, Copy, FileText, Trash2, X } from "lucide-react";
import type { BoardSourceRecord } from "../api/client.js";
import { useDialogFocus } from "../hooks/useDialogFocus.js";
import { usePresenceExiting } from "../hooks/useAnimatedMount.js";

interface SourcesModalProps {
  open: boolean;
  boardName: string;
  sources: BoardSourceRecord[];
  loading: boolean;
  onClose: () => void;
  onDelete: (sourceId: string) => void;
}

const MODE_LABELS: Record<BoardSourceRecord["mode"], string> = {
  board: "全盘生成",
  expand_node: "子画布拆解",
  patch_layer: "增量融入",
  note: "原文材料",
};

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export const SourcesModal: React.FC<SourcesModalProps> = ({
  open,
  boardName,
  sources,
  loading,
  onClose,
  onDelete,
}) => {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const exiting = usePresenceExiting();
  const dialogRef = useDialogFocus<HTMLDivElement>(open);

  useEffect(() => {
    if (!open) return;
    setActiveId((cur) => (cur && sources.some((s) => s.id === cur) ? cur : sources[0]?.id ?? null));
  }, [open, sources]);

  useEffect(() => {
    if (!open || exiting) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [exiting, onClose, open]);

  if (!open) return null;

  const active = sources.find((s) => s.id === activeId) ?? sources[0] ?? null;

  const handleCopy = async (rec: BoardSourceRecord) => {
    try {
      await navigator.clipboard.writeText(rec.content);
      setCopiedId(rec.id);
      window.setTimeout(() => setCopiedId((cur) => (cur === rec.id ? null : cur)), 1600);
    } catch {
      // Clipboard blocked in restricted contexts
    }
  };

  return (
    <div
      className="df-modal-scrim"
      data-testid="sources-modal"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="df-sources-panel"
        role="dialog"
        aria-modal="true"
        aria-label="本盘原文溯源"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="df-sources-head">
          <div className="df-sources-title">
            <FileText size={14} strokeWidth={1.9} />
            <span>{boardName ? `「${boardName}」原文溯源` : "原文溯源"}</span>
          </div>
          <button type="button" className="df-icon-btn" aria-label="关闭" onClick={onClose}>
            <X size={14} strokeWidth={1.9} />
          </button>
        </div>

        {loading && sources.length === 0 ? (
          <div className="df-sources-empty">加载原文记录…</div>
        ) : sources.length === 0 ? (
          <div className="df-sources-empty" data-testid="sources-empty">暂无原文记录</div>
        ) : (
          <div className="df-sources-body">
            <div className="df-sources-list" role="tablist" aria-label="原文列表">
              {sources.map((rec) => (
                <button
                  key={rec.id}
                  type="button"
                  role="tab"
                  aria-selected={active?.id === rec.id}
                  className={`df-source-item${active?.id === rec.id ? " active" : ""}`}
                  data-testid="source-list-item"
                  onClick={() => setActiveId(rec.id)}
                >
                  <span className="df-source-item-title">{rec.title || MODE_LABELS[rec.mode]}</span>
                  <span className="df-source-item-meta">
                    <span>{MODE_LABELS[rec.mode]}</span>
                    <span>·</span>
                    <span>{formatTime(rec.createdAt)}</span>
                  </span>
                </button>
              ))}
            </div>

            {active && (
              <div className="df-sources-detail">
                <div className="df-sources-detail-bar">
                  <span>
                    {active.summary ? `${active.summary} · ` : ""}
                    {active.content.length} 字
                  </span>
                  <div className="df-sources-detail-acts">
                    <button
                      type="button"
                      className="df-chip"
                      data-testid="source-copy-btn"
                      onClick={() => void handleCopy(active)}
                    >
                      {copiedId === active.id ? <Check size={12.5} /> : <Copy size={12.5} />}
                      <span>{copiedId === active.id ? "已复制" : "复制"}</span>
                    </button>
                    <button
                      type="button"
                      className="df-icon-btn"
                      data-testid="source-delete-btn"
                      aria-label="删除原文记录"
                      title="删除此记录"
                      onClick={() => onDelete(active.id)}
                    >
                      <Trash2 size={13} strokeWidth={1.85} />
                    </button>
                  </div>
                </div>
                <pre className="df-sources-content" data-testid="source-detail-content">
                  {active.content}
                </pre>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
