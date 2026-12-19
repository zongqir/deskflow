import { useEffect, useRef, useState } from "react";

export interface VisualViewportState {
  /** Exact visible height above any soft keyboard (px) */
  height: number;
  /** Exact visual viewport vertical offset from layout viewport top (non-zero on iOS Safari) */
  offsetTop: number;
  /** True while soft keyboard shrinks visualViewport significantly below orientation baseline */
  keyboardOpen: boolean;
}

const KEYBOARD_HEIGHT_DELTA_PX = 100;

function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return (el as HTMLElement).isContentEditable === true;
}

/**
 * Locks DeskFlow's mobile shell (.df-app.is-mobile) directly to the live visualViewport box
 * via CSS vars (--vv-height / --vv-top). Works identically across:
 * - iOS Safari / Standalone PWA (where innerHeight stays static and vv.offsetTop jumps > 0)
 * - Android Chrome / WebViews with interactive-widget=resizes-content (where innerHeight & vv.height both shrink)
 */
export function useVisualViewport(enabled: boolean): VisualViewportState {
  const baselineHeightRef = useRef<number>(
    typeof window !== "undefined" ? Math.round(window.visualViewport?.height ?? window.innerHeight) : 0
  );
  const lastOrientationWidthRef = useRef<number>(
    typeof window !== "undefined" ? Math.round(window.visualViewport?.width ?? window.innerWidth) : 0
  );

  const [state, setState] = useState<VisualViewportState>(() => ({
    height: typeof window !== "undefined" ? Math.round(window.visualViewport?.height ?? window.innerHeight) : 0,
    offsetTop: typeof window !== "undefined" ? Math.max(0, Math.round(window.visualViewport?.offsetTop ?? 0)) : 0,
    keyboardOpen: false,
  }));

  useEffect(() => {
    const rootStyle = document.documentElement.style;
    if (!enabled || typeof window === "undefined") {
      rootStyle.removeProperty("--vv-height");
      rootStyle.removeProperty("--vv-top");
      return;
    }

    const vv = window.visualViewport;
    let rafId = 0;
    const timers: number[] = [];

    const sync = () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        const width = Math.round(vv?.width ?? window.innerWidth);
        const height = Math.round(vv?.height ?? window.innerHeight);
        const offsetTop = Math.max(0, Math.round(vv?.offsetTop ?? 0));

        // Reset baseline on orientation flip or whenever viewport grows / no input is focused
        if (Math.abs(width - lastOrientationWidthRef.current) > 80) {
          lastOrientationWidthRef.current = width;
          baselineHeightRef.current = Math.max(height, window.innerHeight);
        } else if (height > baselineHeightRef.current || !isEditableElement(document.activeElement)) {
          baselineHeightRef.current = Math.max(height, window.innerHeight);
        }

        const heightDrop = baselineHeightRef.current - height;
        const keyboardOpen = heightDrop >= KEYBOARD_HEIGHT_DELTA_PX;

        rootStyle.setProperty("--vv-height", `${height}px`);
        rootStyle.setProperty("--vv-top", `${offsetTop}px`);

        setState((prev) =>
          prev.height === height &&
          prev.offsetTop === offsetTop &&
          prev.keyboardOpen === keyboardOpen
            ? prev
            : { height, offsetTop, keyboardOpen }
        );
      });
    };

    const scheduleDelayedSyncs = () => {
      while (timers.length > 0) {
        const id = timers.pop();
        if (id !== undefined) window.clearTimeout(id);
      }
      for (const delay of [60, 180, 340, 520]) {
        timers.push(window.setTimeout(sync, delay));
      }
    };

    const onFocusOut = () => {
      scheduleDelayedSyncs();
      // iOS Safari occasionally leaves layout scroll shifted after dismissing the soft keyboard
      timers.push(
        window.setTimeout(() => {
          if (!isEditableElement(document.activeElement) && (window.scrollY > 0 || (vv?.offsetTop ?? 0) > 0)) {
            window.scrollTo(0, 0);
            sync();
          }
        }, 160)
      );
    };

    sync();
    vv?.addEventListener("resize", sync);
    vv?.addEventListener("scroll", sync);
    window.addEventListener("resize", sync);
    window.addEventListener("orientationchange", scheduleDelayedSyncs);
    window.addEventListener("focusin", scheduleDelayedSyncs);
    window.addEventListener("focusout", onFocusOut);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      timers.forEach((id) => window.clearTimeout(id));
      vv?.removeEventListener("resize", sync);
      vv?.removeEventListener("scroll", sync);
      window.removeEventListener("resize", sync);
      window.removeEventListener("orientationchange", scheduleDelayedSyncs);
      window.removeEventListener("focusin", scheduleDelayedSyncs);
      window.removeEventListener("focusout", onFocusOut);
      rootStyle.removeProperty("--vv-height");
      rootStyle.removeProperty("--vv-top");
    };
  }, [enabled]);

  return state;
}
