import { useEffect, useRef } from "react";
import { useDrag } from "@use-gesture/react";
import { hapticTap } from "./useMobileRowSwipe.js";

export type SheetSwipeDirection = "down" | "left";

const DISMISS_TRANSITION = "transform 135ms cubic-bezier(0.32, 0.72, 0, 1)";
const SPRING_BACK_TRANSITION = "transform 220ms cubic-bezier(0.22, 1.24, 0.36, 1)";
const SCRIM_FADE_TRANSITION = "opacity 160ms ease-out";

export function computeDampedSheetOffset(rawDelta: number, direction: SheetSwipeDirection): number {
  if (direction === "down") {
    return rawDelta >= 0 ? rawDelta : -Math.min(18, Math.abs(rawDelta) * 0.16);
  }
  return rawDelta <= 0 ? rawDelta : Math.min(14, rawDelta * 0.14);
}

export interface SheetDismissEvalInput {
  rawDelta: number;
  velocity: number;
  dir: number;
  direction: SheetSwipeDirection;
  panelSize: number;
}

export function shouldDismissSheetSwipe({
  rawDelta,
  velocity,
  dir,
  direction,
  panelSize,
}: SheetDismissEvalInput): boolean {
  const progress = direction === "down" ? rawDelta : -rawDelta;
  if (progress <= 0) return false;
  const isDismissDir = direction === "down" ? dir > 0 : dir < 0;
  const threshold = Math.max(56, Math.min(104, Math.round(panelSize * 0.28)));
  return progress >= threshold || (isDismissDir && velocity >= 0.45 && progress >= 28);
}

export function computeScrimFade(progressPx: number, panelSize: number): number {
  const ratio = Math.max(0, progressPx) / Math.max(160, panelSize);
  return Math.max(0.08, Math.min(1, 1 - ratio * 0.92));
}

function isInteractiveInputTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
}

export interface UseSheetSwipeDismissParams {
  enabled: boolean;
  direction: SheetSwipeDirection;
  panelRef: React.RefObject<HTMLElement | null>;
  scrimRef?: React.RefObject<HTMLElement | null>;
  scrollSelector?: string;
  onDismiss: () => void;
}

/**
 * 60fps GPU-direct drag-to-dismiss physics via @use-gesture/react for mobile bottom sheets
 * (drag down) and side drawers (drag left), with zero per-frame React re-renders.
 */
export function useSheetSwipeDismiss({
  enabled,
  direction,
  panelRef,
  scrimRef,
  scrollSelector,
  onDismiss,
}: UseSheetSwipeDismissParams) {
  const cleanupRef = useRef<(() => void) | null>(null);
  const dismissedRef = useRef(false);
  const startedInScrollRef = useRef(false);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    if (!enabled) {
      cleanupRef.current?.();
      cleanupRef.current = null;
      dismissedRef.current = false;
    }
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, [enabled]);

  const bind = useDrag(
    ({
      first,
      last,
      active,
      canceled,
      movement: [mx, my],
      velocity: [vx, vy],
      direction: [dxDir, dyDir],
      event,
      cancel,
    }) => {
      const panelEl = panelRef.current;
      if (!panelEl || dismissedRef.current) return;
      const scrimEl = scrimRef?.current ?? null;
      const rawDelta = direction === "down" ? my : mx;
      const vel = direction === "down" ? vy : vx;
      const dir = direction === "down" ? dyDir : dxDir;

      if (first) {
        if (isInteractiveInputTarget(event.target)) {
          cancel();
          return;
        }
        startedInScrollRef.current = false;
        if (direction === "down" && scrollSelector && event.target instanceof Element) {
          const scrollEl = event.target.closest(scrollSelector);
          if (scrollEl) {
            if (scrollEl.scrollTop > 1) {
              cancel();
              return;
            }
            startedInScrollRef.current = true;
          }
        }
        cleanupRef.current?.();
        cleanupRef.current = null;
      }

      if (active && !canceled) {
        if (direction === "down" && startedInScrollRef.current && rawDelta < -2) {
          cancel();
          return;
        }
        const damped = computeDampedSheetOffset(rawDelta, direction);
        const panelSize = direction === "down" ? panelEl.offsetHeight || 320 : panelEl.offsetWidth || 300;
        const progress = direction === "down" ? Math.max(0, damped) : Math.max(0, -damped);
        panelEl.style.willChange = "transform";
        panelEl.style.transition = "none";
        panelEl.style.transform =
          direction === "down" ? `translate3d(0, ${damped}px, 0)` : `translate3d(${damped}px, 0, 0)`;
        if (scrimEl) {
          scrimEl.style.transition = "none";
          scrimEl.style.opacity = String(computeScrimFade(progress, panelSize));
        }
        return;
      }

      if (last || canceled) {
        const panelSize = direction === "down" ? panelEl.offsetHeight || 320 : panelEl.offsetWidth || 300;
        const willDismiss =
          !canceled && shouldDismissSheetSwipe({ rawDelta, velocity: vel, dir, direction, panelSize });

        cleanupRef.current?.();
        let settled = false;

        if (willDismiss) {
          dismissedRef.current = true;
          hapticTap(7);
          const finishDismiss = () => {
            if (settled) return;
            settled = true;
            panelEl.removeEventListener("transitionend", onEnd);
            window.clearTimeout(timer);
            cleanupRef.current = null;
            onDismissRef.current();
          };
          const onEnd = (ev: TransitionEvent) => {
            if (ev.target === panelEl && ev.propertyName === "transform") finishDismiss();
          };
          const timer = window.setTimeout(finishDismiss, 170);
          cleanupRef.current = () => {
            settled = true;
            panelEl.removeEventListener("transitionend", onEnd);
            window.clearTimeout(timer);
          };
          panelEl.addEventListener("transitionend", onEnd);
          panelEl.style.transition = DISMISS_TRANSITION;
          panelEl.style.transform =
            direction === "down" ? "translate3d(0, 100%, 0)" : "translate3d(-100%, 0, 0)";
          if (scrimEl) {
            scrimEl.style.transition = SCRIM_FADE_TRANSITION;
            scrimEl.style.opacity = "0";
          }
          return;
        }

        const finishReset = () => {
          if (settled) return;
          settled = true;
          panelEl.removeEventListener("transitionend", onEnd);
          window.clearTimeout(timer);
          if (panelRef.current === panelEl) {
            panelEl.style.transition = "";
            panelEl.style.transform = "";
            panelEl.style.willChange = "";
          }
          if (scrimEl) {
            scrimEl.style.transition = "";
            scrimEl.style.opacity = "";
          }
          cleanupRef.current = null;
        };
        const onEnd = (ev: TransitionEvent) => {
          if (ev.target === panelEl && ev.propertyName === "transform") finishReset();
        };
        const timer = window.setTimeout(finishReset, 260);
        cleanupRef.current = () => {
          settled = true;
          panelEl.removeEventListener("transitionend", onEnd);
          window.clearTimeout(timer);
        };
        panelEl.addEventListener("transitionend", onEnd);
        panelEl.style.transition = SPRING_BACK_TRANSITION;
        panelEl.style.transform = "translate3d(0, 0, 0)";
        if (scrimEl) {
          scrimEl.style.transition = SCRIM_FADE_TRANSITION;
          scrimEl.style.opacity = "1";
        }
        if (Math.abs(rawDelta) < 1) finishReset();
      }
    },
    {
      enabled,
      axis: direction === "down" ? "y" : "x",
      filterTaps: true,
      threshold: 6,
      pointer: { touch: true },
    }
  );

  return bind;
}
