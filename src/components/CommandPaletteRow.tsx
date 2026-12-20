import React from "react";
import { ArrowUpRight, Check, CornerDownRight, LayoutGrid, Sparkles, Star } from "lucide-react";
import type { BoardSummary, CardPortalRef, SearchHit } from "../../shared/types.js";
import { resolveCardDeadlineView } from "../../shared/deadline.js";
import { useI18n } from "../hooks/useLocale.js";
import type { QuickCommandItem } from "./commandPaletteItems.js";

export type UnifiedEntry =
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

export interface CommandPaletteRowProps {
  entry: UnifiedEntry;
  isSel: boolean;
  activeBoardId: string | null;
  queryTokens: string[];
  busyId: string | null;
  onHover: () => void;
  onActivate: () => void;
  onToggleDone: (e: React.MouseEvent, hit: SearchHit) => void;
  onInsertPortal?: (ref: CardPortalRef) => void;
  onClose: () => void;
}

export const CommandPaletteRow: React.FC<CommandPaletteRowProps> = ({
  entry,
  isSel,
  activeBoardId,
  queryTokens,
  busyId,
  onHover,
  onActivate,
  onToggleDone,
  onInsertPortal,
  onClose,
}) => {
  const { locale, t } = useI18n();

  if (entry.kind === "board") {
    const b = entry.board;
    const [swPre, swSuf] = t("cmd.switchBoard", { name: "\u0000" }).split("\u0000");
    return (
      <button
        type="button"
        className={`df-cmd-item df-cmd-ai-item${isSel ? " active" : ""}`}
        data-testid="cmd-board-item"
        onMouseEnter={onHover}
        onClick={onActivate}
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
        type="button"
        className={`df-cmd-item df-cmd-ai-item${isSel ? " active" : ""}`}
        data-testid={entry.cmd.testId}
        onMouseEnter={onHover}
        onClick={onActivate}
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
        type="button"
        className={`df-cmd-item df-cmd-ai-item${isSel ? " active" : ""}`}
        data-testid="cmd-ai-create-board"
        onMouseEnter={onHover}
        onClick={onActivate}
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
      className={`df-cmd-item${isSel ? " active" : ""}${hit.done ? " is-done" : ""}`}
      onMouseEnter={onHover}
      onClick={onActivate}
    >
      <button
        type="button"
        className={`df-cmd-check${hit.done ? " checked" : ""}`}
        title={hit.done ? t("cmd.unmarkDone") : t("cmd.markDone")}
        disabled={busyId === key}
        onClick={(e) => onToggleDone(e, hit)}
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
};
