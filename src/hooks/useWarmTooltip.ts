import { useCallback, useEffect, useRef, useState } from "react";
import type React from "react";
import { clamp } from "../domain/geometry.js";

const TIP_DELAY_MS = 220;
const TIP_WARM_MS = 260;

export interface WarmTipState {
  label: string;
  kbd?: string;
  cx: number;
}

const IS_APPLE_PLATFORM =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || "");

export function formatModKbd(key: string): string {
  return IS_APPLE_PLATFORM ? `⌘${key}` : `Ctrl+${key}`;
}

/**
 * Shared warm-group tooltip controller (220ms cold hover, 0ms instant slide across sibling icons,
 * viewport-edge clamped via container rect so right-edge chrome never clips off-screen).
 */
export function useWarmTooltip(
  containerRef: React.RefObject<HTMLElement | null>,
  disabled = false
) {
  const [tip, setTip] = useState<WarmTipState | null>(null);
  const warmRef = useRef(false);
  const openTimerRef = useRef<number | null>(null);
  const coolTimerRef = useRef<number | null>(null);

  const clearOpenTimer = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
  }, []);

  const dismissTip = useCallback(() => {
    clearOpenTimer();
    setTip(null);
  }, [clearOpenTimer]);

  const showTipFor = useCallback(
    (el: HTMLElement, label: string, kbd?: string, instant = false) => {
      if (disabled) return;
      if (coolTimerRef.current !== null) {
        window.clearTimeout(coolTimerRef.current);
        coolTimerRef.current = null;
      }
      clearOpenTimer();

      const container = containerRef.current;
      const barW = container?.offsetWidth || 160;
      const barLeft = container?.getBoundingClientRect().left ?? 0;
      const winW = typeof window !== "undefined" ? window.innerWidth : 1440;
      const rawCx = el.offsetLeft + el.offsetWidth / 2;
      const estHalfTip = Math.max(32, label.length * 6.5 + (kbd ? kbd.length * 4.2 + 16 : 0) + 12);
      const minCx = Math.max(12, 10 + estHalfTip - barLeft);
      const maxCx = Math.min(barW - 12, winW - 10 - estHalfTip - barLeft);
      const cx = minCx <= maxCx ? clamp(rawCx, minCx, maxCx) : clamp(rawCx, 12, barW - 12);
      const next: WarmTipState = { label, kbd, cx: Math.round(cx) };

      if (instant || warmRef.current) {
        warmRef.current = true;
        setTip(next);
      } else {
        openTimerRef.current = window.setTimeout(() => {
          openTimerRef.current = null;
          warmRef.current = true;
          setTip(next);
        }, TIP_DELAY_MS);
      }
    },
    [clearOpenTimer, containerRef, disabled]
  );

  const handleLeave = useCallback(() => {
    clearOpenTimer();
    setTip(null);
    if (coolTimerRef.current !== null) window.clearTimeout(coolTimerRef.current);
    coolTimerRef.current = window.setTimeout(() => {
      coolTimerRef.current = null;
      warmRef.current = false;
    }, TIP_WARM_MS);
  }, [clearOpenTimer]);

  useEffect(() => {
    if (disabled) dismissTip();
  }, [disabled, dismissTip]);

  useEffect(() => {
    return () => {
      if (openTimerRef.current !== null) window.clearTimeout(openTimerRef.current);
      if (coolTimerRef.current !== null) window.clearTimeout(coolTimerRef.current);
    };
  }, []);

  const bindTip = useCallback(
    (label: string, kbd?: string) => ({
      "aria-label": label,
      onMouseEnter: (e: React.MouseEvent<HTMLElement>) => showTipFor(e.currentTarget, label, kbd),
      onFocus: (e: React.FocusEvent<HTMLElement>) => {
        if (e.currentTarget.matches(":focus-visible")) showTipFor(e.currentTarget, label, kbd, true);
      },
      onBlur: dismissTip,
      onPointerDown: dismissTip,
    }),
    [dismissTip, showTipFor]
  );

  return { tip, bindTip, dismissTip, handleLeave };
}
