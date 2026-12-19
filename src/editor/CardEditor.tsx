import React, { lazy, Suspense, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { BranchSide } from "../domain/branchLayout.js";
import { escapeHtmlText, isSafeUrl } from "../../shared/sanitize.js";
import { DEEP_LINK_EVENT, parseCardDeepLink } from "../../shared/deepLink.js";
import { INLINE_TAG_SEARCH_EVENT, type InlineTagSearchDetail } from "../../shared/cardMeta.js";
import { sanitizeHtmlInBrowser, toggleCheckboxInHtml } from "./sanitizeDom.js";
import { decorateInlineTagsInHtml } from "./inlineTagsDom.js";

const LazyCardRichEditor = lazy(() => import("./CardRichEditor.js"));

interface CardEditorProps {
  nodeId?: string;
  html: string;
  editing: boolean;
  /** When defined, starts editing by replacing old content with this initial text (type-to-overwrite) */
  overrideText?: string | null;
  isNew?: boolean;
  /** Optional ref populated with a direct commit callback while editing */
  commitRef?: React.MutableRefObject<(() => void) | null>;
  /** Optional ref populated with a direct commit+branch callback while editing */
  tabBranchRef?: React.MutableRefObject<((side?: BranchSide) => void) | null>;
  /** Clamp very tall read-mode cards with a soft bottom fade mask when content actually overflows */
  clamp?: boolean;
  /** Layout dependency key (e.g. width/weight/shape) so overflow re-evaluates after card resize */
  layoutKey?: string;
  /** Called synchronously after layout when read-mode prose overflow state changes */
  onOverflowChange?: (overflowing: boolean) => void;
  onCommit: (nextHtml: string) => void;
  onCancel: () => void;
  onTabBranch: (nextHtml: string, side?: BranchSide) => void;
  onToggleReadCheckbox: (nextHtml: string) => void;
}

export const CardEditor: React.FC<CardEditorProps> = ({
  nodeId,
  html,
  editing,
  overrideText,
  clamp = true,
  layoutKey,
  onOverflowChange,
  commitRef,
  tabBranchRef,
  onCommit,
  onCancel,
  onTabBranch,
  onToggleReadCheckbox,
}) => {
  const proseRef = useRef<HTMLDivElement>(null);
  const onOverflowChangeRef = useRef(onOverflowChange);
  onOverflowChangeRef.current = onOverflowChange;
  const [clampState, setClampState] = useState<{ overflowing: boolean; compact: boolean }>({
    overflowing: false,
    compact: false,
  });
  const safeHtml = useMemo(() => sanitizeHtmlInBrowser(html || "<p></p>"), [html]);
  const displayHtml = useMemo(() => decorateInlineTagsInHtml(safeHtml), [safeHtml]);

  useLayoutEffect(() => {
    if (editing || !clamp) {
      setClampState((prev) =>
        prev.overflowing || prev.compact ? { overflowing: false, compact: false } : prev
      );
      onOverflowChangeRef.current?.(false);
      return;
    }
    const el = proseRef.current;
    if (!el) return;
    const overflowing = el.scrollHeight > el.clientHeight + 2;
    const compact = overflowing && el.clientHeight <= 26;
    setClampState((prev) =>
      prev.overflowing === overflowing && prev.compact === compact
        ? prev
        : { overflowing, compact }
    );
    onOverflowChangeRef.current?.(overflowing);
  }, [clamp, editing, layoutKey, safeHtml]);

  const handleReadPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.tagName === "INPUT" || target.closest("a") || target.closest(".df-inline-tag")) {
      e.stopPropagation();
    }
  };

  const triggerTagSearch = (tagEl: Element) => {
    const tag = tagEl.getAttribute("data-inline-tag");
    if (!tag) return;
    window.dispatchEvent(
      new CustomEvent<InlineTagSearchDetail>(INLINE_TAG_SEARCH_EVENT, { detail: { tag } })
    );
  };

  const handleReadClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const tagEl = target.closest(".df-inline-tag");
    if (tagEl) {
      e.stopPropagation();
      e.preventDefault();
      triggerTagSearch(tagEl);
      return;
    }
    const anchor = target.closest("a");
    if (anchor) {
      e.stopPropagation();
      e.preventDefault();
      const href = anchor.getAttribute("href");
      if (href && isSafeUrl(href)) {
        const deepLink = parseCardDeepLink(href, window.location.origin);
        if (deepLink) {
          window.dispatchEvent(new CustomEvent(DEEP_LINK_EVENT, { detail: deepLink }));
        } else {
          window.open(href, "_blank", "noopener,noreferrer");
        }
      }
      return;
    }
    if (target.tagName === "INPUT" && (target as HTMLInputElement).type === "checkbox") {
      e.stopPropagation();
      const container = proseRef.current;
      if (!container) return;
      const allChecks = Array.from(
        container.querySelectorAll('ul[data-type="taskList"] > li input[type="checkbox"]')
      );
      const idx = allChecks.indexOf(target as HTMLInputElement);
      if (idx >= 0) {
        onToggleReadCheckbox(toggleCheckboxInHtml(safeHtml, idx));
      }
    }
  };

  const handleReadKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const target = e.target as HTMLElement;
    const tagEl = target.closest(".df-inline-tag");
    if (!tagEl) return;
    e.stopPropagation();
    e.preventDefault();
    triggerTagSearch(tagEl);
  };

  const readView = (
    <div
      ref={proseRef}
      className={`df-prose${clamp ? " clamp-box" : ""}${clamp && clampState.overflowing ? " clamped" : ""}${clamp && clampState.compact ? " clamped-compact" : ""}`}
      onPointerDown={handleReadPointerDown}
      onClick={handleReadClick}
      onKeyDown={handleReadKeyDown}
      dangerouslySetInnerHTML={{ __html: displayHtml }}
    />
  );

  if (editing) {
    const startHtml =
      overrideText !== undefined && overrideText !== null
        ? `<p>${escapeHtmlText(overrideText)}</p>`
        : html;
    return (
      <Suspense fallback={readView}>
        <LazyCardRichEditor
          nodeId={nodeId}
          initialHtml={startHtml}
          commitRef={commitRef}
          tabBranchRef={tabBranchRef}
          onCommit={onCommit}
          onCancel={onCancel}
          onTabBranch={onTabBranch}
        />
      </Suspense>
    );
  }

  return readView;
};
