import { useCallback, useEffect, useRef, useState } from "react";
import type { CardNode, ViewportState } from "../../shared/types.js";
import {
  CARD_PROSE_CLAMP_H,
  clampCardHeight,
  clampCardWidth,
  estimateCardBox,
} from "../domain/index.js";
import type { Point } from "../domain/geometry.js";
import { bindCapturedWindowPointer } from "./nodeDragHelpers.js";
import type { CanvasRuntimeState, ResizeNodeMeta } from "./canvasTypes.js";

const AXIS_ENGAGE_PX = 10;
const COMPACT_LINE_MAX_H = 26;

export interface UseNodeResizeParams {
  viewportRef: React.MutableRefObject<ViewportState>;
  runtimeRef: React.MutableRefObject<Pick<CanvasRuntimeState, "activeOrb">>;
  spaceDownRef: React.MutableRefObject<boolean>;
  touchPtsRef: React.MutableRefObject<Map<number, Point>>;
  pinchRef: React.MutableRefObject<unknown>;
  onResizeNode?: (
    nodeId: string,
    nextSize: { w?: number | null; h?: number | null },
    meta?: ResizeNodeMeta
  ) => void;
}

function restoreInlineWidth(el: HTMLElement, explicitW: number | undefined): void {
  if (typeof explicitW === "number" && Number.isFinite(explicitW)) {
    const clamped = clampCardWidth(explicitW);
    el.style.width = `${clamped}px`;
    el.style.maxWidth = "none";
  } else {
    el.style.width = "";
    el.style.maxWidth = "";
  }
}

function restoreInlineHeight(el: HTMLElement, explicitH: number | undefined): void {
  if (typeof explicitH === "number" && Number.isFinite(explicitH)) {
    el.style.setProperty("--card-prose-max-h", `${clampCardHeight(explicitH)}px`);
  } else {
    el.style.removeProperty("--card-prose-max-h");
  }
}

function syncProseClampPreview(el: HTMLElement): void {
  const prose = el.querySelector<HTMLElement>(".df-prose");
  if (!prose) return;
  const overflowing = prose.scrollHeight > prose.clientHeight + 2;
  prose.classList.toggle("clamped", overflowing);
  prose.classList.toggle("clamped-compact", overflowing && prose.clientHeight <= COMPACT_LINE_MAX_H);
}

export function useNodeResize({
  viewportRef,
  runtimeRef,
  spaceDownRef,
  touchPtsRef,
  pinchRef,
  onResizeNode,
}: UseNodeResizeParams) {
  const [resizingState, setResizingState] = useState<{ nodeId: string; initialW: number } | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  const handleResizePointerDown = useCallback(
    (e: React.PointerEvent, node: CardNode) => {
      if (!onResizeNode) return;
      if (e.button !== 0 || spaceDownRef.current || runtimeRef.current.activeOrb) return;
      if (e.pointerType === "touch" && (pinchRef.current || touchPtsRef.current.size >= 2)) return;

      e.stopPropagation();
      e.preventDefault();

      const handleEl = e.currentTarget as HTMLElement;
      const nodeEl = handleEl.closest<HTMLElement>("[data-node-id]");
      if (!nodeEl) return;

      const proseEl = nodeEl.querySelector<HTMLElement>(".df-prose");
      const startW = Math.round(nodeEl.offsetWidth || estimateCardBox(node).w);
      const startOuterH = Math.round(nodeEl.offsetHeight || estimateCardBox(node).h);
      const startProseH = Math.round(proseEl?.clientHeight || (node.h ?? CARD_PROSE_CLAMP_H));
      const sx = e.clientX;
      const sy = e.clientY;
      const prevBodyCursor = document.body.style.cursor;
      const hadExplicitW = node.w !== undefined;
      const hadExplicitH = node.h !== undefined;

      let moved = false;
      let aborted = false;
      let maxAbsDx = 0;
      let maxAbsDy = 0;
      let widthEngaged = hadExplicitW;
      let heightEngaged = hadExplicitH;
      let liveW = clampCardWidth(startW);
      let liveH = clampCardHeight(startProseH);
      let rafId = 0;

      const restoreAll = () => {
        restoreInlineWidth(nodeEl, node.w);
        restoreInlineHeight(nodeEl, node.h);
        syncProseClampPreview(nodeEl);
      };

      const applyLiveSize = () => {
        if (widthEngaged) {
          nodeEl.style.width = `${liveW}px`;
          nodeEl.style.maxWidth = "none";
        } else {
          restoreInlineWidth(nodeEl, node.w);
        }
        if (heightEngaged) {
          nodeEl.style.setProperty("--card-prose-max-h", `${liveH}px`);
        } else {
          restoreInlineHeight(nodeEl, node.h);
        }
        syncProseClampPreview(nodeEl);
        const badge = nodeEl.querySelector<HTMLElement>("[data-testid='node-resize-badge']");
        if (badge) {
          const shownW = Math.round(widthEngaged ? liveW : nodeEl.offsetWidth);
          badge.textContent = heightEngaged ? `${shownW}×${liveH}` : `${shownW}px`;
        }
      };

      const cancelPendingRaf = () => {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
      };

      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === "Escape") {
          ev.preventDefault();
          ev.stopPropagation();
          aborted = true;
          cancelPendingRaf();
          restoreAll();
          document.body.style.cursor = prevBodyCursor;
          setResizingState(null);
        }
      };

      window.addEventListener("keydown", onKeyDown, true);
      const teardown = () => {
        cancelPendingRaf();
        window.removeEventListener("keydown", onKeyDown, true);
        document.body.style.cursor = prevBodyCursor;
        setResizingState(null);
        cleanupRef.current = null;
      };
      cleanupRef.current = () => {
        aborted = true;
        restoreAll();
        teardown();
      };

      bindCapturedWindowPointer(
        handleEl,
        e.pointerId,
        (ev) => {
          if (aborted) return;
          if (pinchRef.current || touchPtsRef.current.size >= 2) {
            aborted = true;
            cancelPendingRaf();
            restoreAll();
            document.body.style.cursor = prevBodyCursor;
            setResizingState(null);
            return;
          }
          const dx = ev.clientX - sx;
          const dy = ev.clientY - sy;
          if (!moved && Math.hypot(dx, dy) < 3) return;
          if (!moved) {
            moved = true;
            document.body.style.cursor = "nwse-resize";
            setResizingState({ nodeId: node.id, initialW: startW });
          }
          maxAbsDx = Math.max(maxAbsDx, Math.abs(dx));
          maxAbsDy = Math.max(maxAbsDy, Math.abs(dy));
          widthEngaged =
            hadExplicitW ||
            maxAbsDx >= AXIS_ENGAGE_PX ||
            (maxAbsDx >= 3 && maxAbsDy < AXIS_ENGAGE_PX && maxAbsDx >= maxAbsDy);
          heightEngaged =
            hadExplicitH ||
            maxAbsDy >= AXIS_ENGAGE_PX ||
            (maxAbsDy >= 3 && maxAbsDx < AXIS_ENGAGE_PX && maxAbsDy > maxAbsDx);

          const scale = Math.max(0.1, viewportRef.current.scale);
          liveW = clampCardWidth(startW + dx / scale);
          liveH = clampCardHeight(startProseH + dy / scale);
          if (!rafId) {
            rafId = window.requestAnimationFrame(() => {
              rafId = 0;
              if (!aborted) applyLiveSize();
            });
          }
        },
        (ev) => {
          const isCancel = ev.type === "pointercancel";
          cancelPendingRaf();
          if (aborted || isCancel) {
            restoreAll();
            teardown();
            return;
          }
          if (moved) {
            applyLiveSize();
            const measuredWidth = Math.round(nodeEl.offsetWidth);
            const measuredHeight = Math.round(nodeEl.offsetHeight);
            const fullProseH = proseEl ? Math.round(proseEl.scrollHeight) : 0;
            const nextW = widthEngaged ? liveW : undefined;
            let nextH: number | null | undefined;
            if (heightEngaged) {
              if (fullProseH > 0 && liveH >= fullProseH && fullProseH <= CARD_PROSE_CLAMP_H) {
                nextH = null;
                restoreInlineHeight(nodeEl, undefined);
              } else {
                nextH = liveH;
              }
            }
            teardown();
            onResizeNode(
              node.id,
              { w: nextW, h: nextH },
              { prevWidth: startW, prevHeight: startOuterH, measuredWidth, measuredHeight }
            );
          } else {
            teardown();
          }
        }
      );
    },
    [onResizeNode, pinchRef, runtimeRef, spaceDownRef, touchPtsRef, viewportRef]
  );

  const handleResetWidth = useCallback(
    (e: React.MouseEvent, node: CardNode) => {
      e.stopPropagation();
      e.preventDefault();
      if (!onResizeNode || (node.w === undefined && node.h === undefined)) return;
      const handleEl = e.currentTarget as HTMLElement;
      const nodeEl = handleEl.closest<HTMLElement>("[data-node-id]");
      const prevWidth = Math.round(nodeEl?.offsetWidth || node.w || 0);
      const prevHeight = Math.round(nodeEl?.offsetHeight || 0);
      onResizeNode(node.id, { w: null, h: null }, { prevWidth, prevHeight });
    },
    [onResizeNode]
  );

  return {
    resizingNodeId: resizingState?.nodeId ?? null,
    resizingInitialW: resizingState?.initialW ?? null,
    handleResizePointerDown,
    handleResetWidth,
  };
}
