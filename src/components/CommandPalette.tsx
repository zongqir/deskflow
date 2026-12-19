import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Check, CornerDownRight, LayoutGrid, Search, Sparkles, Star, X } from "lucide-react";
import type { BoardSummary, CardPortalRef, SearchHit } from "../../shared/types.js";
import { api } from "../api/client.js";
import { resolveCardDeadlineView } from "../../shared/deadline.js";
import { searchOfflineBoards, tokenizeSearchQuery } from "../domain/offlineSearch.js";
import { useDialogFocus } from "../hooks/useDialogFocus.js";
import { usePresenceExiting } from "../hooks/useAnimatedMount.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import { useI18n } from "../hooks/useLocale.js";
import { isImeComposing } from "../utils/ime.js";
import {
  buildContextCommands,
  buildPaletteCommands,
  type CommandPaletteActions,
  type QuickCommandItem,
} from "./commandPaletteItems.js";

export type { CommandPaletteActions };

interface CommandPaletteProps {
  open: boolean;
  isOffline?: boolean;
  boards?: BoardSummary[];
  activeBoardId?: string | null;
  theme?: "day" | "night";
  actions?: CommandPaletteActions;
  onClose: () => void;
  onJumpToHit: (hit: SearchHit) => void;
  onQuickToggleDone: (hit: SearchHit) => Promise<void>;
  onInsertPortal?: (ref: CardPortalRef) => void;
  onAiCreateBoard?: (prompt: string) => void;
  onExportImage?: () => void;
}

type UnifiedEntry =
  | { kind: "board"; board: BoardSummary }
  | { kind: "cmd"; cmd: QuickCommandItem }
  | { kind: "ai"; prompt: string }
  | { kind: "hit"; hit: SearchHit };

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function renderHighlighted(text: string, tokens: string[]): React.ReactNode {
  if (!text || tokens.length === 0) return text;
  const unique = Array.from(new Set(tokens.filter((t) => t.length > 0))).sort(
    (a, b) => b.length - a.length
  );
  if (unique.length === 0) return text;
  const re = new RegExp(`(${unique.map(escapeRegExp).join("|")})`, "gi");
  const parts = text.split(re);
  if (parts.length <= 1) return text;
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="df-cmd-mark">
        {part}
      </mark>
    ) : (
      part
    )
  );
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  isOffline = false,
  boards = [],
  activeBoardId = null,
  theme = "day",
  actions,
  onClose,
  onJumpToHit,
  onQuickToggleDone,
  onInsertPortal,
  onAiCreateBoard,
  onExportImage,
}) => {
  const { locale, t } = useI18n();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const exiting = usePresenceExiting();
  const dialogRef = useDialogFocus<HTMLDivElement>(open);
  const reqSeqRef = useRef(0);
  const pendingSearchQuery = useUiTransientStore((s) => s.pendingSearchQuery);

  useEffect(() => {
    if (!open) return;
    const store = useUiTransientStore.getState();
    setQuery(store.pendingSearchQuery ?? "");
    if (store.pendingSearchQuery !== null) store.clearPendingSearchQuery();
    setActiveIdx(0);
    window.requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  useEffect(() => {
    if (!open || pendingSearchQuery === null) return;
    setQuery(pendingSearchQuery);
    setActiveIdx(0);
    useUiTransientStore.getState().clearPendingSearchQuery();
    window.requestAnimationFrame(() => inputRef.current?.focus());
  }, [open, pendingSearchQuery]);

  const trimmed = query.trim();
  const isCommandOnly = trimmed.startsWith(">");
  const searchTerm = isCommandOnly ? trimmed.slice(1).trim() : trimmed;
  const isTriage = trimmed.length === 0;

  useEffect(() => {
    if (!open) return;
    if (isCommandOnly) {
      setHits([]);
      setLoading(false);
      setActiveIdx(0);
      return;
    }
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
    }, trimmed ? 120 : 0);
    return () => window.clearTimeout(timer);
  }, [isCommandOnly, isOffline, open, trimmed]);

  const queryTokens = useMemo(
    () => (isTriage || isCommandOnly ? [] : tokenizeSearchQuery(searchTerm)),
    [isCommandOnly, isTriage, searchTerm]
  );

  const matchedBoards = useMemo(() => {
    if (isTriage || isCommandOnly || !actions?.onSelectBoard || queryTokens.length === 0) return [];
    return boards
      .filter((b) => {
        const low = b.name.toLowerCase();
        return queryTokens.every((tok) => low.includes(tok));
      })
      .slice(0, 5);
  }, [actions?.onSelectBoard, boards, isCommandOnly, isTriage, queryTokens]);

  const matchedCommands = useMemo<QuickCommandItem[]>(() => {
    void locale;
    if (isTriage) return buildContextCommands(actions, "");
    return buildPaletteCommands({
      actions,
      isOffline,
      isCommandOnly,
      searchTerm,
      theme,
      onExportImage,
    });
  }, [actions, isCommandOnly, isOffline, isTriage, locale, onExportImage, searchTerm, theme]);

  const entries = useMemo<UnifiedEntry[]>(() => {
    const out: UnifiedEntry[] = [];
    for (const board of matchedBoards) out.push({ kind: "board", board });
    for (const cmd of matchedCommands) out.push({ kind: "cmd", cmd });
    if (onAiCreateBoard && !isOffline && !isCommandOnly && trimmed.length >= 2) {
      out.push({ kind: "ai", prompt: trimmed });
    }
    for (const hit of hits) out.push({ kind: "hit", hit });
    return out;
  }, [hits, isCommandOnly, isOffline, matchedBoards, matchedCommands, onAiCreateBoard, trimmed]);

  useEffect(() => {
    setActiveIdx((i) => (entries.length === 0 ? 0 : Math.min(i, entries.length - 1)));
  }, [entries.length]);

  if (!open) return null;

  const activateEntry = (entry: UnifiedEntry) => {
    if (entry.kind === "board") {
      onClose();
      actions?.onSelectBoard?.(entry.board.id);
    } else if (entry.kind === "cmd") {
      onClose();
      entry.cmd.run();
    } else if (entry.kind === "ai") {
      onClose();
      onAiCreateBoard?.(entry.prompt);
    } else {
      onJumpToHit(entry.hit);
      onClose();
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (exiting) return;
    e.stopPropagation();
    if (isImeComposing(e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIdx((i) => (entries.length > 0 ? (i + 1) % entries.length : 0));
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((i) => (entries.length > 0 ? (i - 1 + entries.length) % entries.length : 0));
      return;
    }
    if (e.key === "Enter" && entries[activeIdx]) {
      e.preventDefault();
      const target = entries[activeIdx];
      if (e.shiftKey && onInsertPortal) {
        if (target.kind === "board" && target.board.id !== activeBoardId) {
          onInsertPortal({ boardId: target.board.id, fallbackTitle: target.board.name });
          onClose();
          return;
        }
        if (target.kind === "hit") {
          onInsertPortal({
            boardId: target.hit.boardId,
            nodeId: target.hit.nodeId,
            fallbackTitle: target.hit.title,
          });
          onClose();
          return;
        }
      }
      activateEntry(target);
    }
  };

  const handleToggleDoneClick = async (e: React.MouseEvent, hit: SearchHit) => {
    e.stopPropagation();
    const key = `${hit.boardId}:${hit.nodeId}`;
    if (busyId) return;
    setBusyId(key);
    try {
      await onQuickToggleDone(hit);
      if (isTriage) {
        setHits((prev) => prev.filter((h) => !(h.boardId === hit.boardId && h.nodeId === hit.nodeId)));
      } else {
        setHits((prev) =>
          prev.map((h) =>
            h.boardId === hit.boardId && h.nodeId === hit.nodeId ? { ...h, done: !h.done } : h
          )
        );
      }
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
        ref={dialogRef}
        className="df-cmd-panel"
        data-testid="command-palette"
        role="dialog"
        aria-modal="true"
        aria-label={t("cmd.aria")}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="df-cmd-input-row">
          <Search size={15} strokeWidth={1.9} className="df-cmd-ico" />
          <input
            ref={inputRef}
            className="df-cmd-input"
            data-testid="cmd-palette-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("cmd.placeholder")}
          />
          {query && (
            <button type="button" className="df-icon-btn" title={t("common.clear")} onClick={() => setQuery("")}>
              <X size={13} />
            </button>
          )}
          <kbd className="df-kbd">Esc</kbd>
        </div>

        <div className="df-cmd-subhead">
          <span>
            {isOffline ? t("cmd.offlinePrefix") : ""}
            {isTriage
              ? t("cmd.triageHeader", { count: hits.length })
              : isCommandOnly
                ? t("cmd.commandsHeader", { count: matchedCommands.length })
                : loading
                  ? t("cmd.searching")
                  : t("cmd.hitsHeader", { boards: matchedBoards.length, cards: hits.length })}
          </span>
          <span className="df-cmd-hint">{t("cmd.hint")}</span>
        </div>

        <div className="df-cmd-list">
          {entries.length === 0 && !loading ? (
            <div className="df-cmd-empty">{isTriage ? t("cmd.triageEmpty") : t("cmd.searchEmpty")}</div>
          ) : (
            entries.map((entry, idx) => {
              const isSel = idx === activeIdx;
              if (entry.kind === "board") {
                const b = entry.board;
                const [swPre, swSuf] = t("cmd.switchBoard", { name: "\u0000" }).split("\u0000");
                return (
                  <button
                    key={`board:${b.id}`}
                    type="button"
                    className={`df-cmd-item df-cmd-ai-item${isSel ? " active" : ""}`}
                    data-testid="cmd-board-item"
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => activateEntry(entry)}
                  >
                    <span className="df-cmd-ai-ico" aria-hidden="true">
                      <LayoutGrid size={13} strokeWidth={2} />
                    </span>
                    <span className="df-cmd-main">
                      <span className="df-cmd-title">
                        {swPre}{renderHighlighted(b.name, queryTokens)}{swSuf}
                        {b.id === activeBoardId ? t("cmd.currentSuffix") : ""}
                      </span>
                      <span className="df-cmd-scope">
                        <span>{t("common.cardCount", { count: b.cardCount })}</span>
                        {b.archived && <span className="df-cmd-arch">{t("common.archived")}</span>}
                      </span>
                    </span>
                    {onInsertPortal && b.id !== activeBoardId && (
                      <span
                        role="button"
                        tabIndex={-1}
                        className="df-cmd-portal-btn"
                        data-testid="cmd-insert-portal-row"
                        title={t("cmd.insertBoardPortalTip")}
                        onClick={(e) => {
                          e.stopPropagation();
                          onInsertPortal({ boardId: b.id, fallbackTitle: b.name });
                          onClose();
                        }}
                      >
                        <ArrowUpRight size={13} strokeWidth={2} />
                      </span>
                    )}
                  </button>
                );
              }
              if (entry.kind === "cmd") {
                return (
                  <button
                    key={`cmd:${entry.cmd.id}`}
                    type="button"
                    className={`df-cmd-item df-cmd-ai-item${isSel ? " active" : ""}`}
                    data-testid={entry.cmd.testId}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => activateEntry(entry)}
                  >
                    <span className="df-cmd-ai-ico" aria-hidden="true">
                      {entry.cmd.icon}
                    </span>
                    <span className="df-cmd-main">
                      <span className="df-cmd-title">{entry.cmd.label}</span>
                    </span>
                  </button>
                );
              }
              if (entry.kind === "ai") {
                return (
                  <button
                    key="ai:create"
                    type="button"
                    className={`df-cmd-item df-cmd-ai-item${isSel ? " active" : ""}`}
                    data-testid="cmd-ai-create-board"
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => activateEntry(entry)}
                  >
                    <span className="df-cmd-ai-ico" aria-hidden="true">
                      <Sparkles size={13} strokeWidth={2} />
                    </span>
                    <span className="df-cmd-main">
                      <span className="df-cmd-title">{t("cmd.aiGeneratePrompt", { prompt: entry.prompt })}</span>
                    </span>
                  </button>
                );
              }

              const hit = entry.hit;
              const due = resolveCardDeadlineView(hit.deadline, hit.done, undefined, locale);
              const scope =
                hit.trail.length > 0
                  ? `${hit.boardName} / ${hit.trail.join(" / ")}`
                  : hit.boardName;
              const key = `${hit.boardId}:${hit.nodeId}`;
              return (
                <div
                  key={key}
                  className={`df-cmd-item${isSel ? " active" : ""}${hit.done ? " is-done" : ""}`}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => activateEntry(entry)}
                >
                  <button
                    type="button"
                    className={`df-cmd-check${hit.done ? " checked" : ""}`}
                    title={hit.done ? t("cmd.unmarkDone") : t("cmd.markDone")}
                    disabled={busyId === key}
                    onClick={(e) => void handleToggleDoneClick(e, hit)}
                  >
                    <Check size={11} strokeWidth={2.4} />
                  </button>

                  <div className="df-cmd-main">
                    <div className="df-cmd-title-row">
                      {hit.flow === "active" && !hit.done ? (
                        <span className="df-glyph df-glyph-active" style={{ marginTop: 0 }} />
                      ) : hit.flow === "fuzzy" && !hit.done ? (
                        <span className="df-glyph df-glyph-fuzzy" style={{ marginTop: 0 }} />
                      ) : hit.flow === "waiting" && !hit.done ? (
                        <span className="df-glyph df-glyph-waiting" style={{ marginTop: 0 }} />
                      ) : null}
                      {hit.weight === 1 && !hit.done && (
                        <Star size={10.5} fill="currentColor" strokeWidth={1.8} className="df-exec-core-mark" aria-hidden="true" />
                      )}
                      <span className="df-cmd-title">
                        {renderHighlighted(hit.title, queryTokens)}
                      </span>
                      {due && (
                        <span className={`df-due ${due.urgency}`} style={{ pointerEvents: "none" }}>
                          {due.text}
                        </span>
                      )}
                      {hit.archived && <span className="df-cmd-arch">{t("common.archived")}</span>}
                    </div>
                    <div className="df-cmd-scope">
                      <CornerDownRight size={10} strokeWidth={1.8} />
                      <span>{renderHighlighted(scope, queryTokens)}</span>
                      {hit.snippet && hit.snippet !== hit.title && (
                        <span className="df-cmd-snip">· {renderHighlighted(hit.snippet, queryTokens)}</span>
                      )}
                    </div>
                  </div>
                  {onInsertPortal && (
                    <button
                      type="button"
                      className="df-cmd-portal-btn"
                      data-testid="cmd-insert-portal-row"
                      title={t("cmd.insertCardPortalTip")}
                      onClick={(e) => {
                        e.stopPropagation();
                        onInsertPortal({
                          boardId: hit.boardId,
                          nodeId: hit.nodeId,
                          fallbackTitle: hit.title,
                        });
                        onClose();
                      }}
                    >
                      <ArrowUpRight size={13} strokeWidth={2} />
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
