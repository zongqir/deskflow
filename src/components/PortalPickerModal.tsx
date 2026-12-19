import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, FileText, LayoutGrid, Search, X } from "lucide-react";
import type { BoardSummary, CardPortalRef, SearchHit } from "../../shared/types.js";
import { api } from "../api/client.js";
import { searchOfflineBoards } from "../domain/offlineSearch.js";
import { useDialogFocus } from "../hooks/useDialogFocus.js";
import { useI18n } from "../hooks/useLocale.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import { isImeComposing } from "../utils/ime.js";

export interface PortalPickerModalProps {
  open: boolean;
  isOffline?: boolean;
  boards: BoardSummary[];
  activeBoardId: string | null;
  title?: string;
  onClose: () => void;
  onSelect: (ref: CardPortalRef) => void;
}

type PickerEntry =
  | { kind: "board"; board: BoardSummary }
  | { kind: "card"; hit: SearchHit };

export const PortalPickerModal: React.FC<PortalPickerModalProps> = ({
  open,
  isOffline = false,
  boards,
  activeBoardId,
  title,
  onClose,
  onSelect,
}) => {
  const { t } = useI18n();
  const resolvedTitle = title ?? t("portalPicker.titleDefault");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useDialogFocus<HTMLDivElement>(open);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIdx(0);
    window.requestAnimationFrame(() => inputRef.current?.focus());
    const store = useUiTransientStore.getState();
    store.registerBackDismiss("portal-picker", onClose);
    return () => useUiTransientStore.getState().unregisterBackDismiss("portal-picker");
  }, [onClose, open]);

  const trimmed = query.trim();

  useEffect(() => {
    if (!open) return;
    const seq = ++reqSeqRef.current;
    setLoading(true);
    const timer = window.setTimeout(async () => {
      if (isOffline) {
        if (seq === reqSeqRef.current) {
          setHits(searchOfflineBoards(trimmed));
          setActiveIdx(0);
          setLoading(false);
        }
        return;
      }
      try {
        const res = await api.search(trimmed);
        if (seq !== reqSeqRef.current) return;
        setHits(res.hits);
        setActiveIdx(0);
      } catch {
        if (seq === reqSeqRef.current) {
          setHits(searchOfflineBoards(trimmed));
          setActiveIdx(0);
        }
      } finally {
        if (seq === reqSeqRef.current) setLoading(false);
      }
    }, trimmed ? 100 : 0);
    return () => window.clearTimeout(timer);
  }, [isOffline, open, trimmed]);

  const matchedBoards = useMemo(() => {
    const q = trimmed.toLowerCase();
    return boards
      .filter((b) => b.id !== activeBoardId)
      .filter((b) => (!q ? !b.archived : b.name.toLowerCase().includes(q)))
      .slice(0, 12);
  }, [activeBoardId, boards, trimmed]);

  const matchedCards = useMemo(() => {
    return hits
      .filter((h) => (trimmed ? true : h.boardId !== activeBoardId))
      .slice(0, trimmed ? 12 : 6);
  }, [activeBoardId, hits, trimmed]);

  const entries = useMemo<PickerEntry[]>(() => {
    const out: PickerEntry[] = [];
    for (const b of matchedBoards) out.push({ kind: "board", board: b });
    for (const h of matchedCards) out.push({ kind: "card", hit: h });
    return out;
  }, [matchedBoards, matchedCards]);

  if (!open) return null;

  const choose = (entry: PickerEntry) => {
    if (entry.kind === "board") {
      onSelect({ boardId: entry.board.id, fallbackTitle: entry.board.name });
    } else {
      onSelect({
        boardId: entry.hit.boardId,
        nodeId: entry.hit.nodeId,
        fallbackTitle: entry.hit.title,
      });
    }
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (isImeComposing(e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIdx((i) => (entries.length > 0 ? (i + 1) % entries.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((i) => (entries.length > 0 ? (i - 1 + entries.length) % entries.length : 0));
    } else if (e.key === "Enter" && entries[activeIdx]) {
      e.preventDefault();
      choose(entries[activeIdx]);
    }
  };

  const portalHost = document.querySelector(".df-app") ?? document.body;

  return createPortal(
    <div
      className="df-modal-scrim"
      data-testid="portal-picker-modal"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="df-cmd-panel df-portal-picker"
        role="dialog"
        aria-modal="true"
        aria-label={resolvedTitle}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
      >
        <div className="df-cmd-head">
          <Search size={15} strokeWidth={2} className="df-cmd-ico" aria-hidden="true" />
          <input
            ref={inputRef}
            className="df-cmd-input"
            data-testid="portal-picker-input"
            value={query}
            placeholder={t("portalPicker.placeholder")}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button type="button" className="df-cmd-close" aria-label={t("common.close")} onClick={onClose}>
            <X size={15} strokeWidth={2} />
          </button>
        </div>

        <div className="df-cmd-body">
          {matchedBoards.length > 0 && (
            <div className="df-cmd-group">
              <div className="df-cmd-group-title">{t("portalPicker.groupBoards")}</div>
              {matchedBoards.map((b, i) => {
                const active = i === activeIdx;
                return (
                  <button
                    key={b.id}
                    type="button"
                    data-testid="portal-pick-board"
                    data-board-id={b.id}
                    className={`df-cmd-item${active ? " active" : ""}`}
                    onMouseEnter={() => setActiveIdx(i)}
                    onClick={() => choose({ kind: "board", board: b })}
                  >
                    <span className="df-cmd-item-main">
                      <LayoutGrid size={14} strokeWidth={1.8} className="df-portal-pick-ico" />
                      <span className="df-cmd-item-title">{b.name}</span>
                      {b.archived && <span className="df-portal-pick-tag">{t("common.archived")}</span>}
                    </span>
                    <span className="df-portal-pick-right">
                      <span>{t("common.itemCount", { count: b.cardCount })}</span>
                      <ArrowUpRight size={13} strokeWidth={2} />
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {matchedCards.length > 0 && (
            <div className="df-cmd-group">
              <div className="df-cmd-group-title">{t("portalPicker.groupCards")}</div>
              {matchedCards.map((h, idx) => {
                const flatIdx = matchedBoards.length + idx;
                const active = flatIdx === activeIdx;
                return (
                  <button
                    key={`${h.boardId}:${h.nodeId}`}
                    type="button"
                    data-testid="portal-pick-card"
                    className={`df-cmd-item${active ? " active" : ""}`}
                    onMouseEnter={() => setActiveIdx(flatIdx)}
                    onClick={() => choose({ kind: "card", hit: h })}
                  >
                    <span className="df-cmd-item-main">
                      <FileText size={13.5} strokeWidth={1.8} className="df-portal-pick-ico" />
                      <span className="df-cmd-item-title">{h.title}</span>
                    </span>
                    <span className="df-portal-pick-right">
                      <span className="df-portal-pick-board">{h.boardName}</span>
                      <ArrowUpRight size={13} strokeWidth={2} />
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {!loading && entries.length === 0 && (
            <div className="df-cmd-empty">{t("portalPicker.empty")}</div>
          )}
        </div>
      </div>
    </div>,
    portalHost
  );
};
