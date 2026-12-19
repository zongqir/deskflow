import { useLayoutEffect, useRef, useState } from "react";
import {
  autoUpdate,
  computePosition,
  flip,
  offset,
  shift,
  type Padding,
  type Placement,
  type VirtualElement,
} from "@floating-ui/dom";

import type { AnchorBox } from "./anchorBox.js";
export { snapshotDomRect, type AnchorBox } from "./anchorBox.js";

interface UseFloatingAnchorOptions {
  anchor: AnchorBox | null;
  placement?: Placement;
  fallbackPlacements?: Placement[];
  offsetPx?: number;
  paddingPx?: number;
  padding?: Padding;
}

/**
 * Collision-aware viewport positioning via @floating-ui/dom.
 * Handles flip (above/below/side), horizontal shift, and safe viewport padding with zero magic offsets.
 */
export function useFloatingAnchor<T extends HTMLElement>({
  anchor,
  placement = "bottom-start",
  fallbackPlacements,
  offsetPx = 8,
  paddingPx = 12,
  padding,
}: UseFloatingAnchorOptions) {
  const effectivePadding = padding ?? paddingPx;
  const padTop = typeof effectivePadding === "number" ? effectivePadding : (effectivePadding.top ?? paddingPx);
  const padRight = typeof effectivePadding === "number" ? effectivePadding : (effectivePadding.right ?? paddingPx);
  const padBottom = typeof effectivePadding === "number" ? effectivePadding : (effectivePadding.bottom ?? paddingPx);
  const padLeft = typeof effectivePadding === "number" ? effectivePadding : (effectivePadding.left ?? paddingPx);
  const fallbackKey = fallbackPlacements ? fallbackPlacements.join(",") : "";
  const floatingRef = useRef<T | null>(null);
  const [coords, setCoords] = useState<{ x: number; y: number; ready: boolean }>({
    x: anchor?.left ?? 0,
    y: anchor?.bottom ?? 0,
    ready: false,
  });

  const anchorTop = anchor?.top ?? 0;
  const anchorRight = anchor?.right ?? 0;
  const anchorBottom = anchor?.bottom ?? 0;
  const anchorLeft = anchor?.left ?? 0;
  const anchorWidth = anchor?.width ?? 0;
  const anchorHeight = anchor?.height ?? 0;
  const hasAnchor = anchor !== null;

  useLayoutEffect(() => {
    const floatingEl = floatingRef.current;
    if (!hasAnchor || !floatingEl) return;

    let cancelled = false;
    const virtualRef: VirtualElement = {
      getBoundingClientRect: () => ({
        x: anchorLeft,
        y: anchorTop,
        top: anchorTop,
        right: anchorRight,
        bottom: anchorBottom,
        left: anchorLeft,
        width: anchorWidth,
        height: anchorHeight,
      }),
    };

    const parsedFallbacks = fallbackKey ? (fallbackKey.split(",") as Placement[]) : undefined;
    const update = () => {
      const pad = { top: padTop, right: padRight, bottom: padBottom, left: padLeft };
      void computePosition(virtualRef, floatingEl, {
        strategy: "fixed",
        placement,
        middleware: [
          offset(offsetPx),
          flip({ padding: pad, ...(parsedFallbacks ? { fallbackPlacements: parsedFallbacks } : {}) }),
          shift({ padding: pad }),
        ],
      }).then(({ x, y }) => {
        if (!cancelled) {
          setCoords({ x: Math.round(x), y: Math.round(y), ready: true });
        }
      });
    };

    const cleanup = autoUpdate(virtualRef, floatingEl, update);
    return () => {
      cancelled = true;
      cleanup();
    };
  }, [
    anchorBottom,
    anchorHeight,
    anchorLeft,
    anchorRight,
    anchorTop,
    anchorWidth,
    fallbackKey,
    hasAnchor,
    offsetPx,
    padBottom,
    padLeft,
    padRight,
    padTop,
    placement,
  ]);

  const style: React.CSSProperties = {
    position: "fixed",
    left: coords.x,
    top: coords.y,
    visibility: coords.ready ? "visible" : "hidden",
  };

  return { floatingRef, style };
}
