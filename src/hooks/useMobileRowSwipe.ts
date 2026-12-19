import { useCallback, useEffect, useRef, useState } from "react";
import { useDrag } from "@use-gesture/react";

export const SWIPE_TRIGGER_PX = 56;
const SWIPE_FLICK_MIN_PX = 26;
const SWIPE_FLICK_VELOCITY = 0.45;
const IOS_EDGE_GUARD_PX = 26;
const SPRING_BACK_TRANSITION = "transform 240ms cubic-bezier(0.22, 1.28, 0.36, 1)";

export type SwipeHintState = null | "right" | "right-ready" | "left" | "left-ready";

export function hapticTap(ms = 10): void {
  try {
    navigator.vibrate?.(ms);
  } catch {
    // ignore unsupported environments
  }
}

function dampSwipe(rawDx: number): number {
  const sign = rawDx >= 0 ? 1 : -1;
  const abs = Math.abs(rawDx);
  if (abs <= SWIPE_TRIGGER_PX) return rawDx;
  return sign * Math.min(96, SWIPE_TRIGGER_PX + (abs - SWIPE_TRIGGER_PX) * 0.3);
}

interface UseMobileRowSwipeParams {
  nodeId: string;
  disabled: boolean;
  onSwipeRight: (nodeId: string) => void;
  onSwipeLeft: (nodeId: string) => void;
}

/**
 * 60fps GPU-direct swipe physics via @use-gesture/react.
 * Writes translate3d directly to the row ref during drag (zero React re-renders per frame),
 * supports velocity flick + spring-back overshoot, and only flips local reveal state on threshold crossing.
 */
export function useMobileRowSwipe({
  nodeId,
  disabled,
  onSwipeRight,
  onSwipeLeft,
}: UseMobileRowSwipeParams) {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const suppressClickRef = useRef(false);
  const hintRef = useRef<SwipeHintState>(null);
  const cancelResetRef = useRef<(() => void) | null>(null);
  const [swipeHint, setSwipeHint] = useState<SwipeHintState>(null);

  const updateHint = useCallback((next: SwipeHintState) => {
    if (hintRef.current === next) return;
    if ((next === "right-ready" || next === "left-ready") && hintRef.current !== next) {
      hapticTap(7);
    }
    hintRef.current = next;
    setSwipeHint(next);
  }, []);

  useEffect(() => {
    return () => {
      cancelResetRef.current?.();
      cancelResetRef.current = null;
    };
  }, []);

  const bind = useDrag(
    ({
      first,
      last,
      active,
      canceled,
      movement: [mx],
      velocity: [vx],
      direction: [dxDir],
      initial: [initX],
      cancel,
    }) => {
      const el = rowRef.current;
      if (!el) return;

      if (first) {
        if (initX < IOS_EDGE_GUARD_PX || initX > window.innerWidth - 18) {
          cancel();
          return;
        }
        cancelResetRef.current?.();
        cancelResetRef.current = null;
        el.style.willChange = "transform";
      }

      if (active && !canceled) {
        const damped = dampSwipe(mx);
        el.style.transition = "none";
        el.style.transform = `translate3d(${damped}px, 0, 0)`;

        if (damped >= SWIPE_TRIGGER_PX) updateHint("right-ready");
        else if (damped > 6) updateHint("right");
        else if (damped <= -SWIPE_TRIGGER_PX) updateHint("left-ready");
        else if (damped < -6) updateHint("left");
        else updateHint(null);
        return;
      }

      if (last || canceled) {
        if (Math.abs(mx) > 10) {
          suppressClickRef.current = true;
          window.setTimeout(() => {
            suppressClickRef.current = false;
          }, 220);
        }

        const triggeredRight =
          !canceled &&
          (mx >= SWIPE_TRIGGER_PX ||
            (vx >= SWIPE_FLICK_VELOCITY && dxDir > 0 && mx >= SWIPE_FLICK_MIN_PX));
        const triggeredLeft =
          !canceled &&
          (mx <= -SWIPE_TRIGGER_PX ||
            (vx >= SWIPE_FLICK_VELOCITY && dxDir < 0 && mx <= -SWIPE_FLICK_MIN_PX));

        cancelResetRef.current?.();
        let settled = false;
        const finishReset = () => {
          if (settled) return;
          settled = true;
          el.removeEventListener("transitionend", onTransitionEnd);
          window.clearTimeout(safetyTimer);
          if (rowRef.current === el) {
            el.style.transition = "";
            el.style.transform = "";
            el.style.willChange = "";
          }
          updateHint(null);
          cancelResetRef.current = null;
        };
        const onTransitionEnd = (ev: TransitionEvent) => {
          if (ev.target === el && ev.propertyName === "transform") finishReset();
        };
        const safetyTimer = window.setTimeout(finishReset, 320);
        cancelResetRef.current = () => {
          settled = true;
          el.removeEventListener("transitionend", onTransitionEnd);
          window.clearTimeout(safetyTimer);
        };
        el.addEventListener("transitionend", onTransitionEnd);
        el.style.transition = SPRING_BACK_TRANSITION;
        el.style.transform = "translate3d(0, 0, 0)";
        if (Math.abs(mx) < 1) finishReset();

        if (triggeredRight) {
          hapticTap(14);
          onSwipeRight(nodeId);
        } else if (triggeredLeft) {
          hapticTap(14);
          onSwipeLeft(nodeId);
        }
      }
    },
    {
      enabled: !disabled,
      axis: "x",
      filterTaps: true,
      threshold: 10,
      pointer: { touch: true },
    }
  );

  return { rowRef, swipeHint, suppressClickRef, bind };
}
