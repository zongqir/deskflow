import { useEffect } from "react";
import type { ViewportState } from "../../shared/types.js";

interface UseMobileCanvasKeyboardPanParams {
  enabled: boolean;
  editingId: string | null;
  viewportHeight: number;
  stageRef: React.RefObject<HTMLDivElement | null>;
  viewportRef: React.MutableRefObject<ViewportState>;
  onViewportChange: (vp: ViewportState) => void;
}

/**
 * Ensures an inline-edited card on Mobile Canvas stays cleanly visible inside the live
 * visualViewport box whenever the on-screen soft keyboard opens or resizes.
 */
export function useMobileCanvasKeyboardPan({
  enabled,
  editingId,
  viewportHeight,
  stageRef,
  viewportRef,
  onViewportChange,
}: UseMobileCanvasKeyboardPanParams): void {
  useEffect(() => {
    if (!enabled || !editingId) return;

    const ensureVisible = () => {
      const stageEl = stageRef.current;
      if (!stageEl) return;
      const cardEl = stageEl.querySelector<HTMLElement>(
        `[data-node-id="${CSS.escape(editingId)}"]`
      );
      if (!cardEl) return;

      const stageRect = stageEl.getBoundingClientRect();
      const cardRect = cardEl.getBoundingClientRect();
      const headerEl = document.querySelector<HTMLElement>('[data-testid="mobile-header"]');
      const editBarEl = document.querySelector<HTMLElement>('[data-testid="mobile-canvas-edit-bar"]');
      const safeLeft = stageRect.left + 20;
      const safeRight = stageRect.right - 20;
      const safeTop = (headerEl ? headerEl.getBoundingClientRect().bottom : stageRect.top + 52) + 12;
      const safeBottom = editBarEl ? editBarEl.getBoundingClientRect().top - 12 : stageRect.bottom - 20;

      let deltaX = 0;
      if (cardRect.left < safeLeft || cardRect.right > safeRight) {
        const targetCenterX = (safeLeft + safeRight) / 2;
        const cardCenterX = (cardRect.left + cardRect.right) / 2;
        deltaX = Math.round(targetCenterX - cardCenterX);
      }

      let deltaY = 0;
      if (cardRect.bottom > safeBottom || cardRect.top < safeTop) {
        const targetCenterY = safeTop + Math.max(40, (safeBottom - safeTop) * 0.45);
        const cardCenterY = (cardRect.top + cardRect.bottom) / 2;
        deltaY = Math.round(targetCenterY - cardCenterY);
      }

      if (Math.abs(deltaX) < 4 && Math.abs(deltaY) < 4) return;

      const cur = viewportRef.current;
      onViewportChange({
        ...cur,
        x: Math.round(cur.x + deltaX),
        y: Math.round(cur.y + deltaY),
      });
    };

    let rafId = window.requestAnimationFrame(ensureVisible);
    const onVvResize = () => {
      window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(ensureVisible);
    };
    window.visualViewport?.addEventListener("resize", onVvResize);
    // Bounded fallback for animated iOS keyboard reveal when visualViewport fires early
    const fallbackTimer = window.setTimeout(ensureVisible, 260);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.visualViewport?.removeEventListener("resize", onVvResize);
      window.clearTimeout(fallbackTimer);
    };
  }, [editingId, enabled, onViewportChange, stageRef, viewportHeight, viewportRef]);
}
