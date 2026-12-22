import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Focus, FoldHorizontal, Layers2, MoreHorizontal, UnfoldHorizontal } from "lucide-react";
import type { CardNode, CardShape } from "../../shared/types.js";
import type { ResolvedPortalView } from "../domain/portalModel.js";
import { PortalActionBar } from "./PortalCardBody.js";
import { resolveCardDeadlineView } from "../../shared/deadline.js";
import { computeNestedRadar } from "../domain/layerTree.js";
import { clamp } from "../domain/geometry.js";
import { snapshotDomRect, useFloatingAnchor, type AnchorBox } from "../hooks/useFloatingAnchor.js";
import { useAnimatedValue } from "../hooks/useAnimatedMount.js";
import type { SingleBarLayout } from "./canvasGeometry.js";
import { NodeMorePopover } from "./NodeMorePopover.js";
import { useI18n } from "../hooks/useLocale.js";
import { useDayKey } from "../store/useBoardStore.js";

const ICON_SIZE = 14;
const ICON_STROKE = 1.75;
const TIP_DELAY_MS = 220;
const TIP_WARM_MS = 260;

interface ActiveTip {
  label: string;
  kbd?: string;
  cx: number;
}

export interface NodeActionBarProps {
  barRef: React.RefObject<HTMLDivElement | null>;
  sizeRef: React.MutableRefObject<{ w: number; h: number }>;
  node: CardNode;
  layout: SingleBarLayout;
  stageWidth: number;
  hasEdges: boolean;
  canFold?: boolean;
  branchFolded?: boolean;
  spotlightAnchor: boolean;
  onMeasureSize?: (size: { w: number; h: number }) => void;
  onEnterSubCanvas: (nodeId: string) => void;
  onSetDeadline: (nodeId: string, iso: string | undefined) => void;
  onToggleSpotlight: (nodeId: string) => void;
  onToggleFold?: (nodeId: string) => void;
  onSetShape: (nodeId: string, shape: CardShape) => void;
  onGroupIntoFrame?: () => void;
  onTransfer?: (nodeId: string) => void;
  onDelete: (nodeId: string) => void;
  portalView?: ResolvedPortalView | null;
  onOpenPortal?: (node: CardNode) => void;
  onRebindPortal?: (nodeId: string) => void;
  onConvertPortalToCard?: (nodeId: string) => void;
  onRestorePortalTrash?: (trashId: string, nodeId: string) => void;
  onOpenPortalPickerForNode?: (nodeId: string) => void;
}

export const NodeActionBar: React.FC<NodeActionBarProps> = ({
  barRef,
  sizeRef,
  node,
  layout,
  stageWidth,
  hasEdges,
  canFold = false,
  branchFolded = false,
  spotlightAnchor,
  onMeasureSize,
  onEnterSubCanvas,
  onSetDeadline,
  onToggleSpotlight,
  onToggleFold,
  onSetShape,
  onGroupIntoFrame,
  onTransfer,
  onDelete,
  portalView = null,
  onOpenPortal,
  onRebindPortal,
  onConvertPortalToCard,
  onRestorePortalTrash,
  onOpenPortalPickerForNode,
}) => {
  const dayKey = useDayKey();
  const shape: CardShape = node.shape ?? "rect";
  const radar = useMemo(() => computeNestedRadar(node.children), [node.children]);
  const dueInfo = useMemo(
    () => {
      void dayKey;
      return resolveCardDeadlineView(node.deadline, node.done);
    },
    [dayKey, node.deadline, node.done]
  );

  // Measure actual screen-space bar dimensions without layout thrashing during pan/zoom
  useLayoutEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const sync = () => {
      const w = Math.round(el.offsetWidth);
      const h = Math.round(el.offsetHeight);
      if (w > 0 && h > 0 && (w !== sizeRef.current.w || h !== sizeRef.current.h)) {
        sizeRef.current = { w, h };
        onMeasureSize?.({ w, h });
      }
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [barRef, onMeasureSize, sizeRef]);

  // Unified overflow popover with in-place deadline drill-down (zero nested popovers)
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const [moreAnchor, setMoreAnchor] = useState<AnchorBox | null>(null);
  const [moreView, setMoreView] = useState<"main" | "deadline">("main");
  const moreOpen = moreAnchor !== null;
  const morePresence = useAnimatedValue(moreAnchor, 95);
  const closeMore = useCallback(() => {
    setMoreAnchor(null);
    setMoreView("main");
  }, []);
  const { floatingRef: morePopRef, style: morePopStyle } = useFloatingAnchor<HTMLDivElement>({
    anchor: morePresence.value,
    placement: "right-start",
    fallbackPlacements: ["left-start", "top", "bottom"],
    offsetPx: 10,
    padding: { top: 60, bottom: 72, left: 12, right: 12 },
  });

  // Shared-delay warm-group tooltip (220ms cold start, 0ms instant slide across siblings)
  const [tip, setTip] = useState<ActiveTip | null>(null);
  const warmRef = useRef(false);
  const openTimerRef = useRef<number | null>(null);
  const coolTimerRef = useRef<number | null>(null);

  const clearOpenTimer = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
  }, []);

  const dismissTipImmediate = useCallback(() => {
    clearOpenTimer();
    setTip(null);
  }, [clearOpenTimer]);

  const showTipFor = useCallback(
    (el: HTMLElement, label: string, kbd?: string, instant = false) => {
      if (moreOpen) return;
      if (coolTimerRef.current !== null) {
        window.clearTimeout(coolTimerRef.current);
        coolTimerRef.current = null;
      }
      clearOpenTimer();
      const barW = sizeRef.current.w || 74;
      const barLeft = layout.x - barW / 2;
      const rawCx = el.offsetLeft + el.offsetWidth / 2;
      const estHalfTip = Math.max(36, label.length * 6 + (kbd ? kbd.length * 4 + 14 : 0) + 12);
      const minCx = Math.max(14, 10 + estHalfTip - barLeft);
      const maxCx = Math.min(barW - 14, stageWidth - 10 - estHalfTip - barLeft);
      const cx = minCx <= maxCx ? clamp(rawCx, minCx, maxCx) : barW / 2;
      const next: ActiveTip = { label, kbd, cx: Math.round(cx) };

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
    [clearOpenTimer, layout.x, moreOpen, sizeRef, stageWidth]
  );

  const handleBarLeave = useCallback(() => {
    clearOpenTimer();
    setTip(null);
    if (coolTimerRef.current !== null) window.clearTimeout(coolTimerRef.current);
    coolTimerRef.current = window.setTimeout(() => {
      coolTimerRef.current = null;
      warmRef.current = false;
    }, TIP_WARM_MS);
  }, [clearOpenTimer]);

  useEffect(() => {
    return () => {
      if (openTimerRef.current !== null) window.clearTimeout(openTimerRef.current);
      if (coolTimerRef.current !== null) window.clearTimeout(coolTimerRef.current);
    };
  }, []);

  // Close transient overflow popover & tooltip on node switch
  useEffect(() => {
    closeMore();
    dismissTipImmediate();
  }, [node.id, closeMore, dismissTipImmediate]);

  // Dismiss overflow popover on outside click, Escape, or canvas wheel pan/zoom
  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (morePopRef.current?.contains(target)) return;
      if (moreBtnRef.current?.contains(target)) return;
      closeMore();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeMore();
      }
    };
    const onWheel = (e: WheelEvent) => {
      if (morePopRef.current?.contains(e.target as Node)) return;
      closeMore();
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("wheel", onWheel, { passive: true, capture: true });
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("wheel", onWheel, true);
    };
  }, [moreOpen, morePopRef, closeMore]);

  const bindTip = (label: string, kbd?: string) => ({
    "aria-label": kbd ? `${label} (${kbd})` : label,
    onMouseEnter: (e: React.MouseEvent<HTMLButtonElement>) => showTipFor(e.currentTarget, label, kbd),
    onMouseLeave: clearOpenTimer,
    onFocus: (e: React.FocusEvent<HTMLButtonElement>) => {
      if (e.currentTarget.matches(":focus-visible")) showTipFor(e.currentTarget, label, kbd, true);
    },
    onBlur: dismissTipImmediate,
  });

  const { t } = useI18n();
  const showSpotlight = hasEdges || spotlightAnchor;
  const showFold = (canFold || branchFolded) && Boolean(onToggleFold);
  const subLabel = radar.total > 0 ? t("node.subCanvasCount", { count: radar.total }) : t("node.subCanvas");
  const foldLabel = branchFolded ? t("node.unfoldBranch") : t("node.foldBranch");
  const focusLabel = spotlightAnchor ? t("node.exitFocus") : t("node.causalFocus");
  const focusKbd = spotlightAnchor ? "Esc" : "Ctrl+.";
  const moreLabel = dueInfo ? t("node.moreWithDue", { due: dueInfo.text }) : t("node.moreHint");

  if (node.portal) {
    return (
      <PortalActionBar
        barRef={barRef}
        node={node}
        layout={layout}
        portalView={portalView}
        onOpenPortal={onOpenPortal}
        onRebindPortal={onRebindPortal}
        onConvertPortalToCard={onConvertPortalToCard}
        onRestorePortalTrash={onRestorePortalTrash}
        onDelete={onDelete}
      />
    );
  }

  return (
    <>
      <div
        ref={barRef}
        className="df-node-bar"
        data-testid="node-action-bar"
        data-target-node-id={node.id}
        data-placement={layout.placement}
        role="toolbar"
        aria-label={t("node.actionsAria")}
        style={{
          left: `${layout.x}px`,
          top: `${layout.y}px`,
          visibility: layout.visible ? "visible" : "hidden",
          pointerEvents: layout.visible ? "auto" : "none",
        }}
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onMouseLeave={handleBarLeave}
      >
        <button
          type="button"
          className={`df-nab-btn${radar.total > 0 ? " has-badge" : ""}`}
          data-testid="node-act-subcanvas"
          {...bindTip(subLabel, "Space")}
          onClick={() => {
            dismissTipImmediate();
            setMoreAnchor(null);
            onEnterSubCanvas(node.id);
          }}
        >
          <Layers2 size={ICON_SIZE} strokeWidth={ICON_STROKE} />
          {radar.total > 0 && <span className="df-nab-count">{radar.total}</span>}
        </button>

        {showFold && onToggleFold && (
          <button
            type="button"
            className={`df-nab-btn${branchFolded ? " is-active" : ""}`}
            data-testid="node-act-fold"
            aria-pressed={branchFolded}
            {...bindTip(foldLabel, "Ctrl+/")}
            onClick={() => {
              dismissTipImmediate();
              setMoreAnchor(null);
              onToggleFold(node.id);
            }}
          >
            {branchFolded ? (
              <UnfoldHorizontal size={ICON_SIZE} strokeWidth={ICON_STROKE} />
            ) : (
              <FoldHorizontal size={ICON_SIZE} strokeWidth={ICON_STROKE} />
            )}
          </button>
        )}

        {showSpotlight && (
          <button
            type="button"
            className={`df-nab-btn${spotlightAnchor ? " is-active" : ""}`}
            data-testid="node-act-spotlight"
            aria-pressed={spotlightAnchor}
            {...bindTip(focusLabel, focusKbd)}
            onClick={() => {
              dismissTipImmediate();
              setMoreAnchor(null);
              onToggleSpotlight(node.id);
            }}
          >
            <Focus size={ICON_SIZE} strokeWidth={ICON_STROKE} />
          </button>
        )}

        <button
          ref={moreBtnRef}
          type="button"
          className={`df-nab-btn${moreOpen ? " is-open" : ""}${dueInfo ? " has-due" : ""}`}
          data-testid="node-act-more"
          aria-haspopup="menu"
          aria-expanded={moreOpen}
          {...bindTip(moreLabel)}
          onClick={(e) => {
            dismissTipImmediate();
            if (moreOpen) {
              closeMore();
            } else {
              setMoreView("main");
              void import("../components/DeadlinePopover.js").catch(() => {});
              const btnRect = e.currentTarget.getBoundingClientRect();
              const cardRect = document
                .querySelector<HTMLElement>(`[data-node-id="${node.id}"]`)
                ?.getBoundingClientRect();
              if (cardRect) {
                const top = Math.min(btnRect.top, cardRect.top);
                const bottom = Math.max(btnRect.bottom, cardRect.bottom);
                const left = Math.min(btnRect.left, cardRect.left);
                const right = Math.max(btnRect.right, cardRect.right);
                setMoreAnchor({ top, right, bottom, left, width: right - left, height: bottom - top });
              } else {
                setMoreAnchor(snapshotDomRect(btnRect));
              }
            }
          }}
        >
          <MoreHorizontal size={ICON_SIZE} strokeWidth={ICON_STROKE} />
          {dueInfo && <span className={`df-nab-dot ${dueInfo.urgency}`} aria-hidden="true" />}
        </button>

        {tip && !moreOpen && (
          <div
            className="df-nab-tip"
            role="tooltip"
            data-testid="node-action-tooltip"
            style={{ left: `${tip.cx}px` }}
          >
            <span>{tip.label}</span>
            {tip.kbd && <kbd className="df-nab-kbd">{tip.kbd}</kbd>}
          </div>
        )}
      </div>

      {morePresence.value && (
        <NodeMorePopover
          popRef={morePopRef}
          popStyle={morePopStyle}
          exiting={morePresence.exiting}
          moreOpen={moreOpen}
          moreView={moreView}
          node={node}
          shape={shape}
          dueInfo={dueInfo}
          canBindPortal={radar.total === 0 && !node.title.trim()}
          onChangeView={setMoreView}
          onClose={closeMore}
          onSetShape={onSetShape}
          onSetDeadline={onSetDeadline}
          onGroupIntoFrame={onGroupIntoFrame}
          onOpenPortalPickerForNode={onOpenPortalPickerForNode}
          onTransfer={onTransfer}
          onDelete={onDelete}
        />
      )}
    </>
  );
};
