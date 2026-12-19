import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { CardNode } from "../../shared/types.js";

const MAX_SCROLL_ENTRIES = 64;
const HEADER_SCROLL_THRESHOLD_PX = 44;
const scrollMemory = new Map<string, number>();

export function saveMobileScrollPosition(key: string, scrollTop: number): void {
  if (!key) return;
  const clamped = Math.max(0, Math.round(scrollTop));
  if (scrollMemory.has(key)) scrollMemory.delete(key);
  scrollMemory.set(key, clamped);
  if (scrollMemory.size > MAX_SCROLL_ENTRIES) {
    const oldest = scrollMemory.keys().next().value;
    if (oldest !== undefined) scrollMemory.delete(oldest);
  }
}

export function readMobileScrollPosition(key: string): number {
  return key ? (scrollMemory.get(key) ?? 0) : 0;
}

export function clearMobileScrollMemory(): void {
  scrollMemory.clear();
}

/**
 * Preserves per-(board, layer, lens) scroll position across Outline <-> Canvas switches,
 * synchronizes mobile glass-header scroll state, and keeps the actively edited/selected
 * card unobstructed between header and bottom tray.
 */
export function useMobileListScroll(params: {
  listScrollRef: React.RefObject<HTMLDivElement | null>;
  scrollKey?: string;
  onScrollHeaderChange?: (scrolled: boolean) => void;
  editingId: string | null;
  selectedNode: CardNode | null;
  viewportHeight: number;
}): (e: React.UIEvent<HTMLDivElement>) => void {
  const { listScrollRef, scrollKey = "", onScrollHeaderChange, editingId, selectedNode, viewportHeight } = params;
  const lastScrolledRef = useRef(false);
  const onHeaderRef = useRef(onScrollHeaderChange);
  onHeaderRef.current = onScrollHeaderChange;

  const syncHeader = useCallback((top: number) => {
    const next = top > HEADER_SCROLL_THRESHOLD_PX;
    if (next !== lastScrolledRef.current) {
      lastScrolledRef.current = next;
      onHeaderRef.current?.(next);
    }
  }, []);

  useLayoutEffect(() => {
    const scroller = listScrollRef.current;
    if (!scroller || !scrollKey) return;
    const saved = readMobileScrollPosition(scrollKey);
    scroller.scrollTop = saved;
    lastScrolledRef.current = saved > HEADER_SCROLL_THRESHOLD_PX;
    onHeaderRef.current?.(lastScrolledRef.current);
  }, [listScrollRef, scrollKey]);

  const handleListScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      const top = e.currentTarget.scrollTop;
      saveMobileScrollPosition(scrollKey, top);
      syncHeader(top);
    },
    [scrollKey, syncHeader]
  );

  useEffect(() => {
    if (!editingId) return;
    const scrollTarget = () => {
      const el = listScrollRef.current?.querySelector<HTMLElement>(
        `[data-mobile-card-id="${CSS.escape(editingId)}"]`
      );
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
    };
    let rafId = window.requestAnimationFrame(scrollTarget);
    const onVvResize = () => {
      window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(scrollTarget);
    };
    window.visualViewport?.addEventListener("resize", onVvResize);
    const fallbackTimer = window.setTimeout(scrollTarget, 240);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.visualViewport?.removeEventListener("resize", onVvResize);
      window.clearTimeout(fallbackTimer);
    };
  }, [editingId, listScrollRef, viewportHeight]);

  useEffect(() => {
    if (!selectedNode || editingId) return;
    const scroller = listScrollRef.current;
    const el = scroller?.querySelector<HTMLElement>(
      `[data-mobile-card-id="${CSS.escape(selectedNode.id)}"]`
    );
    if (!scroller || !el) return;
    const rafId = window.requestAnimationFrame(() => {
      const rect = el.getBoundingClientRect();
      const scrollerRect = scroller.getBoundingClientRect();
      const headerEl = document.querySelector<HTMLElement>('[data-testid="mobile-header"]');
      const trayEl = document.querySelector<HTMLElement>('[data-testid="mobile-selection-bar"]');
      const safeTop = (headerEl ? headerEl.getBoundingClientRect().bottom : scrollerRect.top + 52) + 8;
      const safeBottom = (trayEl ? trayEl.getBoundingClientRect().top : scrollerRect.bottom - 140) - 10;
      if (rect.bottom > safeBottom) {
        scroller.scrollBy({ top: rect.bottom - safeBottom, behavior: "smooth" });
      } else if (rect.top < safeTop) {
        scroller.scrollBy({ top: rect.top - safeTop, behavior: "smooth" });
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [editingId, listScrollRef, selectedNode, viewportHeight]);

  return handleListScroll;
}
