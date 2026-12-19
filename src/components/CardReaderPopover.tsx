import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, Edit3, Layers2, X } from "lucide-react";
import type { CardNode } from "../../shared/types.js";
import { parseIsoDate, resolveCardDeadlineView } from "../../shared/deadline.js";
import { formatCardCreatedAt } from "../../shared/cardMeta.js";
import { DEEP_LINK_EVENT } from "../../shared/deepLink.js";
import { htmlToMarkdown } from "../../shared/markdown.js";
import { computeNestedRadar } from "../domain/layerTree.js";
import { CardEditor } from "../editor/CardEditor.js";
import { usePresenceExiting } from "../hooks/useAnimatedMount.js";
import { useFloatingAnchor, type AnchorBox } from "../hooks/useFloatingAnchor.js";
import { useSheetSwipeDismiss } from "../hooks/useSheetSwipeDismiss.js";
import { useDayKey } from "../store/useBoardStore.js";
import { useI18n } from "../hooks/useLocale.js";

export interface CardReaderPopoverProps {
  node: CardNode;
  anchor: AnchorBox;
  isMobile: boolean;
  onClose: () => void;
  onStartEdit: (nodeId: string) => void;
  onToggleReadCheckbox: (nodeId: string, nextHtml: string) => void;
  onEnterSubCanvas: (nodeId: string) => void;
  onOpenDeadline: (node: CardNode, rect: DOMRect) => void;
}

const NOOP = () => {};

/**
 * Zero-CLS floating editorial reader for compact clamped cards.
 * - Desktop: @floating-ui/dom collision-aware card anchored beside the source node.
 * - Mobile: native bottom sheet with scrim & touch momentum scroll (shared by canvas & outline list).
 */
export const CardReaderPopover: React.FC<CardReaderPopoverProps> = ({
  node,
  anchor,
  isMobile,
  onClose,
  onStartEdit,
  onToggleReadCheckbox,
  onEnterSubCanvas,
  onOpenDeadline,
}) => {
  const { locale, t } = useI18n();
  const exiting = usePresenceExiting();
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const scrimRef = useRef<HTMLDivElement | null>(null);
  const bindSheetSwipe = useSheetSwipeDismiss({
    enabled: isMobile && !exiting,
    direction: "down",
    panelRef: sheetRef,
    scrimRef,
    scrollSelector: ".df-reader-scroll",
    onDismiss: onClose,
  });

  const dayKey = useDayKey();
  const todayDate = useMemo(() => parseIsoDate(dayKey) ?? new Date(), [dayKey]);
  const radar = useMemo(() => computeNestedRadar(node.children), [node.children]);
  const dueInfo = useMemo(
    () => resolveCardDeadlineView(node.deadline, node.done, todayDate, locale),
    [locale, node.deadline, node.done, todayDate]
  );
  const createdInfo = useMemo(
    () => formatCardCreatedAt(node.createdAt, todayDate, locale),
    [locale, node.createdAt, todayDate]
  );

  const { floatingRef, style } = useFloatingAnchor<HTMLDivElement>({
    anchor: isMobile ? null : anchor,
    placement: "right-start",
    fallbackPlacements: ["left-start", "bottom-start", "top-start"],
    offsetPx: 12,
    padding: { top: 60, bottom: 82, left: 16, right: 16 },
  });

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setCopied(false);
  }, [node.id]);

  useEffect(() => {
    if (exiting) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    const onDeepLink = () => onClose();
    window.addEventListener("keydown", onKey, true);
    window.addEventListener(DEEP_LINK_EVENT, onDeepLink);
    if (isMobile) {
      return () => {
        window.removeEventListener("keydown", onKey, true);
        window.removeEventListener(DEEP_LINK_EVENT, onDeepLink);
      };
    }
    const onDown = (e: PointerEvent) => {
      if (floatingRef.current && !floatingRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onWheel = (e: WheelEvent) => {
      if (floatingRef.current && floatingRef.current.contains(e.target as Node)) return;
      onClose();
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("wheel", onWheel, { passive: true, capture: true });
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener(DEEP_LINK_EVENT, onDeepLink);
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("wheel", onWheel, true);
    };
  }, [exiting, floatingRef, isMobile, onClose]);

  const handleCopy = () => {
    const md = htmlToMarkdown(node.html).trim() || node.title || "";
    if (!md) return;
    void navigator.clipboard?.writeText(md).then(() => {
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1300);
    }).catch(() => {});
  };

  const renderGlyph = () => {
    if (node.done) {
      return (
        <span className="df-glyph df-glyph-done" aria-label={t("orb.done.label")}>
          <Check size={10.5} strokeWidth={2.8} aria-hidden="true" />
        </span>
      );
    }
    if (node.flow === "active") return <span className="df-glyph df-glyph-active" aria-label={t("orb.active.short")} />;
    if (node.flow === "fuzzy") return <span className="df-glyph df-glyph-fuzzy" aria-label={t("orb.fuzzy.short")} />;
    if (node.flow === "waiting") return <span className="df-glyph df-glyph-waiting" aria-label={t("orb.waiting.short")} />;
    if (node.weight === 1) return <span className="df-glyph df-glyph-core" aria-label={t("orb.core.short")} />;
    return <span className="df-reader-dot-plain" aria-hidden="true" />;
  };

  const header = (
    <div className="df-reader-head">
      <div className="df-reader-meta">
        {renderGlyph()}
        {dueInfo && (
          <button
            type="button"
            className={`df-reader-chip is-due ${dueInfo.urgency}`}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              onClose();
              onOpenDeadline(node, rect);
            }}
          >
            {dueInfo.text}
          </button>
        )}
        {radar.total > 0 && (
          <button
            type="button"
            className="df-reader-chip"
            onClick={() => {
              onClose();
              onEnterSubCanvas(node.id);
            }}
          >
            <Layers2 size={11.5} strokeWidth={1.9} aria-hidden="true" />
            <span>{radar.total}</span>
          </button>
        )}
        {createdInfo && (
          <span className="df-reader-created" title={t("time.createdAt", { time: createdInfo.fullText })}>
            {createdInfo.fullText}
          </span>
        )}
      </div>

      <div className="df-reader-acts">
        <button
          type="button"
          className={`df-reader-act${copied ? " is-copied" : ""}`}
          data-testid="reader-copy-btn"
          aria-label={copied ? t("common.copied") : t("reader.copyFull")}
          title={copied ? t("common.copied") : t("reader.copyFull")}
          onClick={handleCopy}
        >
          {copied ? <Check size={13.5} strokeWidth={2.2} /> : <Copy size={13.5} strokeWidth={1.85} />}
        </button>
        <button
          type="button"
          className="df-reader-act is-labeled"
          data-testid="reader-edit-btn"
          aria-label={t("reader.editCard")}
          onClick={() => {
            onClose();
            onStartEdit(node.id);
          }}
        >
          <Edit3 size={13} strokeWidth={1.9} aria-hidden="true" />
          <span>{t("common.edit")}</span>
        </button>
        <button
          type="button"
          className="df-reader-act"
          data-testid="reader-close-btn"
          aria-label={t("reader.close")}
          onClick={onClose}
        >
          <X size={14.5} strokeWidth={1.95} />
        </button>
      </div>
    </div>
  );

  const body = (
    <div
      className={`df-reader-scroll${node.done ? " is-done" : ""}`}
      data-testid="card-reader-scroll"
      onWheel={(e) => e.stopPropagation()}
    >
      <CardEditor
        html={node.html}
        editing={false}
        clamp={false}
        onCommit={NOOP}
        onCancel={NOOP}
        onTabBranch={NOOP}
        onToggleReadCheckbox={(nextHtml) => onToggleReadCheckbox(node.id, nextHtml)}
      />
    </div>
  );

  const portalRoot = document.querySelector(".df-app") ?? document.body;

  if (isMobile) {
    const sheetSwipeProps = bindSheetSwipe();
    return createPortal(
      <>
        <div
          ref={scrimRef}
          className={`df-sheet-scrim${exiting ? " is-exiting" : ""}`}
          data-testid="card-reader-scrim"
          aria-hidden={exiting || undefined}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onClose}
        />
        <div
          ref={sheetRef}
          className={`df-reader-pop is-mobile-sheet${exiting ? " is-exiting" : ""}`}
          data-testid="card-reader-popover"
          data-reader-node-id={node.id}
          data-sheet="mobile"
          role="dialog"
          aria-modal="true"
          aria-hidden={exiting || undefined}
          aria-label={node.title ? t("reader.ariaTitled", { title: node.title }) : t("reader.ariaDefault")}
          {...sheetSwipeProps}
          onPointerDown={(e) => {
            e.stopPropagation();
            sheetSwipeProps.onPointerDown?.(e);
          }}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <div className="df-sheet-handle" aria-hidden="true" />
          {header}
          {body}
        </div>
      </>,
      portalRoot
    );
  }

  return createPortal(
    <div
      ref={floatingRef}
      className={`df-reader-pop${exiting ? " is-exiting" : ""}`}
      data-testid="card-reader-popover"
      data-reader-node-id={node.id}
      data-sheet="desktop"
      role="dialog"
      aria-hidden={exiting || undefined}
      aria-label={node.title ? t("reader.ariaTitled", { title: node.title }) : t("reader.ariaDefault")}
      style={style}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {header}
      {body}
    </div>,
    portalRoot
  );
};
