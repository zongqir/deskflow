import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRightToLine, ChevronDown } from "lucide-react";
import type { CardNode, CardShape, OrbKind, PortSide } from "../../shared/types.js";
import { parseIsoDate, resolveCardDeadlineView } from "../../shared/deadline.js";
import { formatCardCreatedAt, shouldShowCardCreatedAtFooter } from "../../shared/cardMeta.js";
import type { BranchSide } from "../domain/branchLayout.js";
import type { FoldedBranchStats } from "../domain/nodeFold.js";
import type { NodeTopologyInfo } from "../domain/topology.js";
import { computeNestedRadar } from "../domain/layerTree.js";
import type { ResolvedPortalView } from "../domain/portalModel.js";
import { isMultiSelectModifier } from "../domain/wheelPhysics.js";
import { CardEditor } from "../editor/CardEditor.js";
import { snapshotDomRect, type AnchorBox } from "../hooks/anchorBox.js";
import { DecisionShapeBackdrop, NodeFoldBadge, NodeLinkPorts } from "./NodeCardChrome.js";
import { NodeSubCanvasPeek } from "./NodeSubCanvasPeek.js";
import { NodeOpticalGlyph, PortalCardBody } from "./PortalCardBody.js";
import { useDayKey } from "../store/useBoardStore.js";
import { useShowCardTime } from "../store/useBoardPrefsStore.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import { useI18n } from "../hooks/useLocale.js";

export type { PortSide };

interface NodeCardProps {
  node: CardNode;
  overrideX?: number;
  overrideY?: number;
  selected: boolean;
  multiSelected: boolean;
  dragging: boolean;
  resizingW?: boolean;
  resizingInitialW?: number | null;
  editing: boolean;
  overrideText?: string | null;
  isNew?: boolean;
  dimmed: boolean;
  topologyInfo?: NodeTopologyInfo | null;
  showFrontierGate?: boolean;
  dropTarget: boolean;
  dropSide?: PortSide | null;
  linkSourceSide?: PortSide | null;
  absorbTarget: boolean;
  spotlightAnchor: boolean;
  foldedBranch?: FoldedBranchStats | null;
  popped: boolean;
  poppedKind?: OrbKind | null;
  aiReviewStatus?: "added" | "updated" | null;
  isMobile?: boolean;
  inFrame?: boolean;
  frameDepth?: number;
  portalView?: ResolvedPortalView | null;
  tabBranchRef?: React.MutableRefObject<((side?: BranchSide) => void) | null>;
  onOpenPortal?: (node: CardNode) => void;
  onPointerDown: (e: React.PointerEvent, node: CardNode) => void;
  onDoubleClick: (e: React.MouseEvent, node: CardNode) => void;
  onLinkPortDown: (e: React.PointerEvent, node: CardNode, side: PortSide) => void;
  onResizeWidthDown?: (e: React.PointerEvent, node: CardNode) => void;
  onResetWidth?: (e: React.MouseEvent, node: CardNode) => void;
  onEnterSubCanvas: (nodeId: string) => void;
  onToggleFold?: (nodeId: string) => void;
  onOpenDeadline: (node: CardNode, rect: DOMRect) => void;
  onCommitEdit: (nodeId: string, nextHtml: string) => void;
  onCancelEdit: (nodeId: string) => void;
  onTabBranch: (nodeId: string, nextHtml: string, side?: BranchSide) => void;
  onToggleReadCheckbox: (nodeId: string, nextHtml: string) => void;
}

const NodeCardInner: React.FC<NodeCardProps> = ({
  node,
  overrideX,
  overrideY,
  selected,
  multiSelected,
  dragging,
  resizingW = false,
  resizingInitialW = null,
  editing,
  overrideText,
  isNew,
  dimmed,
  topologyInfo = null,
  showFrontierGate = false,
  dropTarget,
  dropSide,
  linkSourceSide = null,
  absorbTarget,
  spotlightAnchor,
  foldedBranch = null,
  popped,
  poppedKind = null,
  aiReviewStatus = null,
  isMobile = false,
  inFrame = false,
  frameDepth,
  portalView = null,
  tabBranchRef,
  onOpenPortal,
  onPointerDown,
  onDoubleClick,
  onLinkPortDown,
  onResizeWidthDown,
  onResetWidth,
  onEnterSubCanvas,
  onToggleFold,
  onOpenDeadline,
  onCommitEdit,
  onCancelEdit,
  onTabBranch,
  onToggleReadCheckbox,
}) => {
  const shape: CardShape = node.shape ?? "rect";
  const orbTarget = useUiTransientStore((s) => s.orbTargetId === node.id);
  const nodeRef = useRef<HTMLDivElement>(null);
  const [boxSize, setBoxSize] = useState({ w: 150, h: 46 });
  const [proseOverflow, setProseOverflow] = useState(false);

  useEffect(() => {
    if (shape !== "decision") return;
    const el = nodeRef.current;
    if (!el) return;
    const sync = () => {
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      if (w > 0 && h > 0) setBoxSize({ w, h });
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [shape, node.html, editing]);

  const { locale, t } = useI18n();
  const dayKey = useDayKey();
  const showCardTime = useShowCardTime();
  const todayDate = useMemo(() => parseIsoDate(dayKey) ?? new Date(), [dayKey]);
  const radar = useMemo(() => computeNestedRadar(node.children), [node.children]);
  const dueInfo = useMemo(
    () => resolveCardDeadlineView(node.deadline, node.done, todayDate, locale),
    [locale, node.deadline, node.done, todayDate]
  );
  const createdInfo = useMemo(
    () =>
      showCardTime && shouldShowCardCreatedAtFooter(node)
        ? formatCardCreatedAt(node.createdAt, todayDate, locale)
        : null,
    [locale, node, showCardTime, todayDate]
  );

  // Delayed hover peek for first-layer children (floating hook mounts only when peekAnchor is active)
  const [peekAnchor, setPeekAnchor] = useState<AnchorBox | null>(null);
  const peekTimerRef = useRef<number | null>(null);

  const schedulePeek = (targetEl: HTMLElement) => {
    if (editing || !node.children || node.children.nodes.length === 0) return;
    if (peekTimerRef.current) window.clearTimeout(peekTimerRef.current);
    const snap = snapshotDomRect(targetEl.getBoundingClientRect());
    peekTimerRef.current = window.setTimeout(() => {
      setPeekAnchor(snap);
    }, 280);
  };

  const cancelPeek = () => {
    if (peekTimerRef.current) {
      window.clearTimeout(peekTimerRef.current);
      peekTimerRef.current = null;
    }
    setPeekAnchor(null);
  };

  useEffect(() => {
    return () => {
      if (peekTimerRef.current) window.clearTimeout(peekTimerRef.current);
    };
  }, []);

  const isPortal = Boolean(node.portal && portalView);
  const classes = [
    "df-node",
    `shape-${shape}`,
    `w-${node.weight}`,
    `f-${node.flow}`,
    isPortal ? "is-portal" : "",
    node.done ? "is-done" : "",
    radar.total > 0 ? "has-children" : "",
    selected ? "selected" : "",
    multiSelected ? "multi-selected" : "",
    dragging ? "is-dragging" : "",
    resizingW ? "is-resizing-w" : "",
    node.w !== undefined ? "has-custom-w" : "",
    node.h !== undefined ? "has-custom-h" : "",
    editing ? "editing" : "",
    isNew ? "is-entering" : "",
    dimmed ? "dimmed" : "",
    orbTarget ? "orb-target" : "",
    dropTarget ? "drop-target" : "",
    absorbTarget ? "absorb-target" : "",
    spotlightAnchor ? "is-spotlight-anchor" : "",
    foldedBranch ? "is-branch-folded" : "",
    popped ? "attach-pop" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const showFooter =
    !isPortal && (Boolean(dueInfo) || Boolean(createdInfo) || radar.total > 0 || proseOverflow);
  const decisionHighlighted = selected || orbTarget || dropTarget || absorbTarget || spotlightAnchor;

  return (
    <div
      ref={nodeRef}
      className={classes}
      data-testid="canvas-node"
      data-node-id={node.id}
      data-selected={selected ? "true" : "false"}
      data-weight={String(node.weight)}
      data-flow={node.flow}
      data-done={node.done ? "true" : "false"}
      data-folded={foldedBranch ? "true" : undefined}
      data-in-frame={inFrame ? "true" : "false"}
      data-frame-depth={frameDepth !== undefined ? String(frameDepth) : undefined}
      data-portal={isPortal ? "true" : undefined}
      data-portal-status={portalView?.status}
      data-due={node.done ? "done" : (dueInfo?.urgency ?? "none")}
      data-topo-role={showFrontierGate && topologyInfo ? topologyInfo.role : undefined}
      data-pop-kind={popped ? (poppedKind ?? "default") : undefined}
      data-ai-review={aiReviewStatus ?? undefined}
      data-clamped={proseOverflow && !editing ? "true" : undefined}
      data-custom-h={node.h !== undefined ? String(Math.round(node.h)) : undefined}
      style={{
        left: `${overrideX ?? node.x}px`,
        top: `${overrideY ?? node.y}px`,
        ...(node.w !== undefined ? { width: `${Math.round(node.w)}px`, maxWidth: "none" } : {}),
        ...(!editing && node.h !== undefined
          ? ({ "--card-prose-max-h": `${Math.round(node.h)}px` } as React.CSSProperties)
          : {}),
      }}
      onPointerDown={(e) => {
        if (!editing) onPointerDown(e, node);
      }}
      onDoubleClick={(e) => {
        if (isPortal) {
          e.stopPropagation();
          onOpenPortal?.(node);
          return;
        }
        if (!editing && !isMultiSelectModifier(e)) onDoubleClick(e, node);
      }}
    >
      {shape === "decision" && (
        <DecisionShapeBackdrop node={node} boxSize={boxSize} highlighted={decisionHighlighted} />
      )}
      <div className="df-node-body">
        {isPortal && portalView ? (
          <PortalCardBody node={node} view={portalView} onOpenPortal={onOpenPortal} />
        ) : (
          <>
            <NodeOpticalGlyph node={node} />
            <CardEditor
              nodeId={node.id}
              html={node.html}
              editing={editing}
              overrideText={overrideText}
              isNew={isNew}
              layoutKey={`${node.w ?? "auto"}:${node.h ?? "auto"}:${node.weight}:${shape}`}
              onOverflowChange={setProseOverflow}
              tabBranchRef={tabBranchRef}
              onCommit={(html) => onCommitEdit(node.id, html)}
              onCancel={() => onCancelEdit(node.id)}
              onTabBranch={(html, side) => onTabBranch(node.id, html, side)}
              onToggleReadCheckbox={(html) => onToggleReadCheckbox(node.id, html)}
            />
          </>
        )}
      </div>

      {!editing && (
        <div className="df-node-macro" aria-hidden="true">
          <div className="df-node-macro-inner" data-macro-pill="">
            {!isPortal && <NodeOpticalGlyph node={node} decorative />}
            <span className="df-node-macro-text">{(isPortal && portalView ? `↗ ${portalView.title}` : node.title) || t("common.blankCard")}</span>
            {foldedBranch && (
              <span
                className={`df-macro-fold-chip${foldedBranch.allDone ? " is-all-done" : foldedBranch.waiting > 0 ? " has-waiting" : ""}`}
                data-testid="node-macro-fold-chip"
              >
                +{foldedBranch.total}
              </span>
            )}
          </div>
        </div>
      )}

      {showFrontierGate && topologyInfo?.isBottleneck && !editing && (
        <span
          className={`df-topo-gate${topologyInfo.role === "clarify" ? " is-clarify" : topologyInfo.role === "waiting" ? " is-waiting" : ""}`}
          data-testid="node-bottleneck-badge"
          aria-label={
            topologyInfo.role === "clarify"
              ? t("node.bottleneckFuzzy", { count: topologyInfo.blockedDownstream })
              : topologyInfo.role === "waiting"
                ? t("node.bottleneckWaiting", { count: topologyInfo.blockedDownstream })
                : t("node.bottleneckCore", { count: topologyInfo.blockedDownstream })
          }
        >
          <ArrowRightToLine size={9.5} strokeWidth={2.2} aria-hidden="true" />
          <span>{topologyInfo.blockedDownstream}</span>
        </span>
      )}

      {showFooter && !editing && (
        <div className="df-node-foot">
          <div className="df-node-foot-main">
            {dueInfo ? (
              <button
                type="button"
                className={`df-due ${dueInfo.urgency}`}
                title={t("time.dueDateTitle", { date: node.deadline ?? "" })}
                onPointerDown={(e) => {
                  if (e.button === 0) e.stopPropagation();
                }}
                onDoubleClick={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenDeadline(node, e.currentTarget.getBoundingClientRect());
                }}
              >
                {dueInfo.text}
              </button>
            ) : createdInfo ? (
              <span
                className="df-created-at"
                data-testid="node-created-at"
                title={t("time.createdAt", { time: createdInfo.fullText })}
              >
                {createdInfo.shortText}
              </span>
            ) : null}
            {proseOverflow && (
              <button
                type="button"
                className="df-read-more"
                data-testid="node-read-more"
                aria-label={t("node.expandFullTextAria")}
                onPointerDown={(e) => {
                  if (e.button === 0) e.stopPropagation();
                }}
                onDoubleClick={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  const cardEl = nodeRef.current ?? e.currentTarget;
                  useUiTransientStore
                    .getState()
                    .openCardReader(node.id, snapshotDomRect(cardEl.getBoundingClientRect()));
                }}
              >
                <ChevronDown size={11} strokeWidth={2.2} aria-hidden="true" />
                <span>{t("node.fullText")}</span>
              </button>
            )}
          </div>

          {radar.total > 0 && (
            <span
              className="df-radar"
              onMouseEnter={(e) => schedulePeek(e.currentTarget)}
              onMouseLeave={cancelPeek}
              onPointerDown={(e) => {
                cancelPeek();
                if (e.button === 0) e.stopPropagation();
              }}
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={(e) => {
                cancelPeek();
                e.stopPropagation();
                onEnterSubCanvas(node.id);
              }}
            >
              {radar.urgent > 0 && <span className="df-radar-dot urgent" />}
              {radar.core > 0 && <span className="df-radar-dot core" />}
              {radar.inProgress > 0 && <span className="df-radar-dot active" />}
              {radar.fuzzy > 0 && <span className="df-radar-dot fuzzy" />}
              {radar.waiting > 0 && <span className="df-radar-dot waiting" />}
              <span className="df-radar-count">↳ {radar.total}</span>
            </span>
          )}
        </div>
      )}

      {/* Desktop hover/selected or Mobile single-selected link & branch ports */}
      {!editing && (!isMobile || (selected && !multiSelected && !dragging) || dropTarget || Boolean(linkSourceSide)) && (
        <NodeLinkPorts
          node={node}
          isMobile={isMobile}
          dropTarget={dropTarget}
          dropSide={dropSide}
          linkSourceSide={linkSourceSide}
          suppressedSides={foldedBranch ? foldedBranch.sides.map((s) => s.side) : null}
          onLinkPortDown={onLinkPortDown}
        />
      )}

      {!editing && foldedBranch && onToggleFold && (
        <NodeFoldBadge nodeId={node.id} stats={foldedBranch} onUnfold={onToggleFold} />
      )}

      {/* Desktop single-selected bottom-right 2D corner resize grip (width + prose window height) */}
      {!editing && !isMobile && selected && !multiSelected && !dragging && !dropTarget && !linkSourceSide && onResizeWidthDown && (
        <div
          data-testid="node-resize-w"
          className={`df-node-resize-w${node.w !== undefined || node.h !== undefined ? " is-custom" : ""}${resizingW ? " is-active" : ""}`}
          role="separator"
          aria-orientation="vertical"
          aria-label={t("node.resizeAria")}
          title={
            node.w !== undefined || node.h !== undefined
              ? t("node.resizeResetTip")
              : t("node.resizeTip")
          }
          onPointerDown={(e) => onResizeWidthDown(e, node)}
          onDoubleClick={(e) => {
            if (onResetWidth) onResetWidth(e, node);
            else e.stopPropagation();
          }}
        >
          {resizingW && (
            <span className="df-node-resize-badge" data-testid="node-resize-badge">
              {Math.round(resizingInitialW ?? node.w ?? boxSize.w)}px
            </span>
          )}
        </div>
      )}

      {peekAnchor && (
        <NodeSubCanvasPeek anchor={peekAnchor} node={node} todayDate={todayDate} />
      )}
    </div>
  );
};

export const NodeCard = React.memo(NodeCardInner);
