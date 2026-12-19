import React, { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, RotateCcw } from "lucide-react";
import type { Board, BoardSummary } from "../../shared/types.js";
import { api, type TrashBoardItem } from "../api/client.js";
import { useI18n } from "../hooks/useLocale.js";

export interface BoardDrawerTrashProps {
  open: boolean;
  isOffline: boolean;
  refreshKey: number;
  onRestored: (board: Board, summary: BoardSummary) => void;
}

function formatTrashTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const BoardDrawerTrash: React.FC<BoardDrawerTrashProps> = ({
  open,
  isOffline,
  refreshKey,
  onRestored,
}) => {
  const { t } = useI18n();
  const [items, setItems] = useState<TrashBoardItem[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  useEffect(() => {
    if (!open || isOffline) return;
    let cancelled = false;
    api
      .listTrash()
      .then((res) => {
        if (!cancelled) setItems(res.items ?? []);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, isOffline, refreshKey]);

  if (items.length === 0) return null;

  const handleRestore = async (item: TrashBoardItem) => {
    if (restoringId) return;
    setRestoringId(item.trashId);
    try {
      const res = await api.restoreTrash(item.trashId);
      setItems((prev) => prev.filter((x) => x.trashId !== item.trashId));
      onRestored(res.board, res.summary);
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <div className="df-drawer-trash" data-testid="drawer-trash-section">
      <button
        type="button"
        className="df-drawer-trash-toggle"
        data-testid="drawer-trash-toggle"
        aria-expanded={expanded}
        onClick={(e) => {
          e.stopPropagation();
          setExpanded((v) => !v);
        }}
      >
        {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <span>{t("drawer.trashTitle", { count: items.length })}</span>
      </button>
      {expanded && (
        <div className="df-drawer-trash-list">
          {items.map((item) => (
            <div key={item.trashId} className="df-trash-row" data-testid="drawer-trash-row">
              <div className="df-trash-main">
                <div className="df-trash-name">{item.name}</div>
                <div className="df-trash-meta">
                  {t("drawer.trashMeta", { count: item.cardCount, time: formatTrashTime(item.deletedAt) })}
                </div>
              </div>
              <button
                type="button"
                className="df-trash-restore-btn"
                data-testid="trash-restore-btn"
                disabled={Boolean(restoringId)}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleRestore(item);
                }}
              >
                <RotateCcw size={11.5} strokeWidth={2} />
                <span>{restoringId === item.trashId ? "…" : t("common.restore")}</span>
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
