import { createContext, useContext, useEffect, useRef, useState } from "react";

export const PresenceExitingContext = createContext(false);

/** True while an ancestor `<Presence>` / `<ValuePresence>` is running its exit animation. */
export function usePresenceExiting(): boolean {
  return useContext(PresenceExitingContext);
}

function prefersReducedMotion(): boolean {
  try {
    return (
      typeof window !== "undefined" &&
      Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
    );
  } catch {
    return false;
  }
}

/**
 * Keeps an overlay mounted briefly while its exit keyframe finishes, then unmounts cleanly.
 * Cancels exit immediately on rapid reopen and skips exit delay under prefers-reduced-motion.
 */
export function useAnimatedMount(
  open: boolean,
  exitMs = 110
): { mounted: boolean; exiting: boolean } {
  const [mounted, setMounted] = useState(open);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (open) {
      setMounted(true);
      return;
    }
    if (!mounted) return;
    if (exitMs <= 0 || prefersReducedMotion()) {
      setMounted(false);
      return;
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setMounted(false);
    }, exitMs);
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [open, mounted, exitMs]);

  return {
    mounted: open || mounted,
    exiting: !open && mounted,
  };
}

/**
 * Retains the last non-null value for `exitMs` after the prop clears so data-driven
 * overlays (toasts, anchored popovers, selection trays, modals) keep their content while fading out.
 */
export function useAnimatedValue<T>(
  value: T | null | undefined,
  exitMs = 110
): { value: T | null; exiting: boolean } {
  const [retained, setRetained] = useState<T | null>(() => value ?? null);
  const timerRef = useRef<number | null>(null);
  const hasValue = value !== null && value !== undefined;

  useEffect(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (hasValue) {
      setRetained(value);
      return;
    }
    if (retained === null) return;
    if (exitMs <= 0 || prefersReducedMotion()) {
      setRetained(null);
      return;
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setRetained(null);
    }, exitMs);
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [hasValue, value, retained, exitMs]);

  return {
    value: hasValue ? value : retained,
    exiting: !hasValue && retained !== null,
  };
}
