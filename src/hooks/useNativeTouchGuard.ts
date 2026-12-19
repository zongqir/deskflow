import { useEffect } from "react";

const NON_TEXT_INPUT_TYPES = new Set([
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "range",
  "color",
  "file",
  "image",
]);

const SELECTABLE_READ_SELECTOR =
  '[data-allow-text-select="true"], .df-reader-scroll, .df-sources-content, .df-token-cmd';

const RECENT_TOUCH_WINDOW_MS = 2000;

export function unwrapEventElement(target: EventTarget | null): Element | null {
  if (!target) return null;
  if (typeof Element !== "undefined" && target instanceof Element) return target;
  if (typeof Node !== "undefined" && target instanceof Node) return target.parentElement;
  const maybeEl = target as { closest?: unknown; parentElement?: Element | null };
  if (typeof maybeEl.closest === "function") return target as Element;
  return maybeEl.parentElement ?? null;
}

/** True only for controls where native caret, text selection and Paste/Copy menu must remain active */
export function isEditableTarget(target: EventTarget | null): boolean {
  const el = unwrapEventElement(target);
  if (!el) return false;
  if ((el as HTMLElement).isContentEditable) return true;
  if (el.closest('textarea, select, [contenteditable]:not([contenteditable="false"])')) {
    return true;
  }
  const input = el.closest("input");
  if (!input) return false;
  const rawType = (input.getAttribute("type") ?? "text").trim().toLowerCase();
  return !NON_TEXT_INPUT_TYPES.has(rawType);
}

/** Explicit opt-in reading/copy surfaces (e.g. full card reader, source viewer, token command box) */
export function isSelectableReadTarget(target: EventTarget | null): boolean {
  const el = unwrapEventElement(target);
  if (!el) return false;
  return el.closest(SELECTABLE_READ_SELECTOR) !== null;
}

export interface NativeGuardDecisionInput {
  target: EventTarget | null;
  isTouchOrPwa: boolean;
  isMobile?: boolean;
}

export function shouldSuppressContextMenu({ target, isTouchOrPwa }: NativeGuardDecisionInput): boolean {
  const el = unwrapEventElement(target);
  if (!el || !el.closest(".df-app")) return false;
  if (isEditableTarget(el)) return false;
  if (el.closest(".df-stage")) return true;
  if (!isTouchOrPwa) return false;
  if (isSelectableReadTarget(el)) return false;
  return true;
}

export function shouldSuppressSelectStart({ target, isTouchOrPwa }: NativeGuardDecisionInput): boolean {
  const el = unwrapEventElement(target);
  if (!el || !el.closest(".df-app")) return false;
  if (isEditableTarget(el) || isSelectableReadTarget(el)) return false;
  return isTouchOrPwa || Boolean(el.closest(".df-stage, .df-mobile-list"));
}

export function shouldSuppressDragStart({
  target,
  isTouchOrPwa,
  isMobile = false,
}: NativeGuardDecisionInput): boolean {
  const el = unwrapEventElement(target);
  if (!el || !el.closest(".df-app")) return false;
  if (isEditableTarget(el)) return false;
  if (!isMobile && el.closest('[draggable="true"]')) return false;
  return isTouchOrPwa || Boolean(el.closest(".df-stage, .df-mobile-list"));
}

function isStandaloneDisplayMode(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (window.matchMedia?.("(display-mode: standalone)").matches) return true;
  } catch {
    // ignore unsupported media query
  }
  return Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone);
}

function isCoarsePointerEnv(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.matchMedia?.("(pointer: coarse)").matches ?? false;
  } catch {
    return false;
  }
}

/**
 * Suppresses accidental browser long-press menus, text selection and link/image ghost drags
 * across mobile, touch and installed PWA surfaces while preserving native editing & copy areas.
 */
export function useNativeTouchGuard(isMobile: boolean): void {
  useEffect(() => {
    let lastTouchAt = 0;

    const markTouch = () => {
      lastTouchAt = Date.now();
    };
    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === "touch" || e.pointerType === "pen") markTouch();
    };

    const resolveTouchOrPwa = (e: Event): boolean => {
      const pointerType = "pointerType" in e ? String((e as PointerEvent).pointerType ?? "") : "";
      const standalone = isStandaloneDisplayMode();
      if (pointerType === "mouse") {
        return isMobile || standalone;
      }
      return (
        isMobile ||
        standalone ||
        pointerType === "touch" ||
        pointerType === "pen" ||
        isCoarsePointerEnv() ||
        Date.now() - lastTouchAt < RECENT_TOUCH_WINDOW_MS
      );
    };

    const onContextMenu = (e: Event) => {
      if (shouldSuppressContextMenu({ target: e.target, isTouchOrPwa: resolveTouchOrPwa(e) })) {
        e.preventDefault();
      }
    };

    const onSelectStart = (e: Event) => {
      if (shouldSuppressSelectStart({ target: e.target, isTouchOrPwa: resolveTouchOrPwa(e) })) {
        e.preventDefault();
      }
    };

    const onDragStart = (e: Event) => {
      if (shouldSuppressDragStart({ target: e.target, isMobile, isTouchOrPwa: resolveTouchOrPwa(e) })) {
        e.preventDefault();
      }
    };

    document.addEventListener("touchstart", markTouch, { capture: true, passive: true });
    document.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
    document.addEventListener("contextmenu", onContextMenu, { capture: true });
    document.addEventListener("selectstart", onSelectStart, { capture: true });
    document.addEventListener("dragstart", onDragStart, { capture: true });
    return () => {
      document.removeEventListener("touchstart", markTouch, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("contextmenu", onContextMenu, true);
      document.removeEventListener("selectstart", onSelectStart, true);
      document.removeEventListener("dragstart", onDragStart, true);
    };
  }, [isMobile]);
}
