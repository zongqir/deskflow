import React, { useEffect, useState } from "react";
import { Check, Copy, FileText, Trash2, X } from "lucide-react";
import type { BoardSourceRecord } from "../api/client.js";
import type { Locale, MessageKey } from "../../shared/i18n/index.js";
import { useDialogFocus } from "../hooks/useDialogFocus.js";
import { useI18n } from "../hooks/useLocale.js";
import { usePresenceExiting } from "../hooks/useAnimatedMount.js";

interface SourcesModalProps {
  open: boolean;
  boardName: string;
  sources: BoardSourceRecord[];
  loading: boolean;
  onClose: () => void;
  onDelete: (sourceId: string) => void;
}

const MODE_KEYS: Record<BoardSourceRecord["mode"], MessageKey> = {
  board: "sources.kindBoard",
  expand_node: "sources.kindExpand",
  patch_layer: "sources.kindPatch",
  note: "sources.kindNote",
};

function formatTime(iso: string, locale: Locale): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(locale === "zh-CN" ? "zh-CN" : "en-US", {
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
  const { locale, t } = useI18n();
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
        aria-label={t("sources.aria")}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="df-sources-head">
          <div className="df-sources-title">
            <FileText size={14} strokeWidth={1.9} />
            <span>{boardName ? t("sources.titleNamed", { name: boardName }) : t("sources.titleDefault")}</span>
          </div>
          <button type="button" className="df-icon-btn" aria-label={t("common.close")} onClick={onClose}>
            <X size={14} strokeWidth={1.9} />
          </button>
        </div>

        {loading && sources.length === 0 ? (
          <div className="df-sources-empty">{t("sources.loading")}</div>
        ) : sources.length === 0 ? (
          <div className="df-sources-empty" data-testid="sources-empty">{t("sources.empty")}</div>
        ) : (
          <div className="df-sources-body">
            <div className="df-sources-list" role="tablist" aria-label={t("sources.listAria")}>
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
                  <span className="df-source-item-title">{rec.title || t(MODE_KEYS[rec.mode])}</span>
                  <span className="df-source-item-meta">
                    <span>{t(MODE_KEYS[rec.mode])}</span>
                    <span>·</span>
                    <span>{formatTime(rec.createdAt, locale)}</span>
                  </span>
                </button>
              ))}
            </div>

            {active && (
              <div className="df-sources-detail">
                <div className="df-sources-detail-bar">
                  <span>
                    {active.summary ? `${active.summary} · ` : ""}
                    {t("common.charsCount", { count: active.content.length })}
                  </span>
                  <div className="df-sources-detail-acts">
                    <button
                      type="button"
                      className="df-chip"
                      data-testid="source-copy-btn"
                      onClick={() => void handleCopy(active)}
                    >
                      {copiedId === active.id ? <Check size={12.5} /> : <Copy size={12.5} />}
                      <span>{copiedId === active.id ? t("common.copied") : t("common.copy")}</span>
                    </button>
                    <button
                      type="button"
                      className="df-icon-btn"
                      data-testid="source-delete-btn"
                      aria-label={t("sources.deleteAria")}
                      title={t("sources.deleteTip")}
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
