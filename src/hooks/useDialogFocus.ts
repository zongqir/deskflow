import { useEffect, useRef } from "react";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import { usePresenceExiting } from "./useAnimatedMount.js";

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'textarea:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(",");

/**
 * Manages modal/drawer dialog focus accessibility:
 * - Saves previously focused trigger element on open and restores it on close
 * - Traps Tab / Shift+Tab cycling within the dialog container
 * - Focuses the dialog container if no descendant already holds focus
 */
export function useDialogFocus<T extends HTMLElement = HTMLDivElement>(open: boolean) {
  const exiting = usePresenceExiting();
  const active = open && !exiting;
  const dialogRef = useRef<T | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!active) return;
    useUiTransientStore.getState().pushModal();
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    prevFocusRef.current = prev;

    const rafId = window.requestAnimationFrame(() => {
      const container = dialogRef.current;
      if (!container) return;
      if (!container.contains(document.activeElement)) {
        const firstInput = container.querySelector<HTMLElement>(
          'input:not([disabled]):not([type="hidden"]), textarea:not([disabled])'
        );
        if (firstInput) firstInput.focus();
        else container.focus();
      }
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const container = dialogRef.current;
      if (!container) return;
      const nodes = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
        (el) => el.offsetParent !== null || el === document.activeElement
      );
      if (nodes.length === 0) {
        e.preventDefault();
        container.focus();
        return;
      }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (!active || active === first || !container.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (!active || active === last || !container.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      useUiTransientStore.getState().popModal();
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("keydown", onKeyDown, true);
      const restore = prevFocusRef.current;
      prevFocusRef.current = null;
      if (restore && restore.isConnected) {
        window.requestAnimationFrame(() => {
          if (restore.isConnected && document.activeElement === document.body) {
            restore.focus();
          }
        });
      }
    };
  }, [active]);

  return dialogRef;
}
