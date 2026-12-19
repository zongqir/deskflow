import React from "react";
import type { BoardRelationsResponse, BoardSummary, CanvasLayer, CardNode, CardShape, EdgeItem, FrameTint, OrbKind, ViewportState } from "../../shared/types.js";
import type { BranchSide } from "../domain/branchLayout.js";
import {
  collectPlacementObstacles,
  findNonOverlappingWorldPos,
  resolvePortalView,
  type Point,
} from "../domain/index.js";
import { NodeActionBar } from "./NodeActionBar.js";
import type { SingleBarLayout } from "./canvasGeometry.js";
import { MultiSelectBar } from "./MultiSelectBar.js";
import { MobileCardSheet } from "./MobileCardSheet.js";
import { ViewportHud } from "./ViewportHud.js";

export interface CanvasFloatingChromeProps {
  layer: CanvasLayer;
  allEdges: EdgeItem[];
  viewport: ViewportState;
  viewportRef: React.MutableRefObject<ViewportState>;
  stageSize: { w: number; h: number };
  zoomPctRef?: React.RefObject<HTMLSpanElement | null>;
  isMobile: boolean;
  selectedIds: Set<string>;
  singleSelectedNode: CardNode | null;
  editingId: string | null;
  spotlightNodeId: string | null;
  attachedOrbs?: Set<OrbKind>;
  singleBar: { node: CardNode; layout: SingleBarLayout } | null;
  multiBarPos: Point | null;
  viewportHudState: { isDrifted: boolean; isLost: boolean };
  marquee: { left: number; top: number; right: number; bottom: number } | null;
  singleBarRef: React.RefObject<HTMLDivElement | null>;
  singleBarSizeRef: React.MutableRefObject<{ w: number; h: number }>;
  multiBarRef: React.RefObject<HTMLDivElement | null>;
  editBranchRef: React.MutableRefObject<((side?: BranchSide) => void) | null>;
  onMeasureSingleBar: (size: { w: number; h: number }) => void;
  onFitView?: () => void;
  onResetZoom100?: () => void;
  onToggleMobileZoom?: () => void;
  onClickOrb?: (kind: OrbKind) => void;
  onStartEdit: (nodeId: string) => void;
  onCancelEdit: (nodeId: string) => void;
  onEnterSubCanvas: (nodeId: string) => void;
  onSetDeadline: (nodeId: string, iso: string | undefined) => void;
  onOpenDeadline: (node: CardNode, rect: DOMRect) => void;
  onOpenDeadlineBatch: (ids: string[], rect: DOMRect) => void;
  onToggleSpotlight: (nodeId: string) => void;
  onSetShape: (nodeId: string, shape: CardShape) => void;
  onCycleShape: (nodeId: string) => void;
  onCycleShapeBatch: (ids: string[]) => void;
  onGroupIntoFrame: (tint?: FrameTint) => void;
  onAutoLayoutBatch: (ids: string[]) => void;
  onAlignNodesBatch: (ids: string[]) => void;
  onWrapNodesIntoParent: (ids: string[]) => void;
  onDeleteSingleNode: (id: string) => void;
  onDeleteNodes: (ids: string[]) => void;
  onTransferNodes?: (ids: string[]) => void;
  onCreateCardAt: (wx: number, wy: number) => void;
  boards?: BoardSummary[];
  portalRelations?: BoardRelationsResponse | null;
  onOpenPortal?: (node: CardNode) => void;
  onRebindPortal?: (nodeId: string) => void;
  onConvertPortalToCard?: (nodeId: string) => void;
  onRestorePortalTrash?: (trashId: string, nodeId: string) => void;
  onOpenPortalPickerForNode?: (nodeId: string) => void;
}

export const CanvasFloatingChrome: React.FC<CanvasFloatingChromeProps> = ({
  layer, allEdges, viewport, viewportRef, stageSize, zoomPctRef, isMobile,
  selectedIds, singleSelectedNode, editingId, spotlightNodeId, attachedOrbs,
  singleBar, multiBarPos, viewportHudState, marquee,
  singleBarRef, singleBarSizeRef, multiBarRef, editBranchRef,
  onMeasureSingleBar, onFitView, onResetZoom100, onToggleMobileZoom, onClickOrb,
  onStartEdit, onCancelEdit, onEnterSubCanvas, onSetDeadline, onOpenDeadline, onOpenDeadlineBatch,
  onToggleSpotlight, onSetShape, onCycleShape, onCycleShapeBatch,
  onGroupIntoFrame, onAutoLayoutBatch, onAlignNodesBatch, onWrapNodesIntoParent,
  onDeleteSingleNode, onDeleteNodes, onTransferNodes, onCreateCardAt,
  boards = [], portalRelations = null, onOpenPortal, onRebindPortal,
  onConvertPortalToCard, onRestorePortalTrash, onOpenPortalPickerForNode,
}) => (
  <>
    {singleBar && (
      <NodeActionBar
        barRef={singleBarRef}
        sizeRef={singleBarSizeRef}
        node={singleBar.node}
        layout={singleBar.layout}
        stageWidth={stageSize.w}
        hasEdges={allEdges.some((e) => e.from === singleBar.node.id || e.to === singleBar.node.id)}
        spotlightAnchor={spotlightNodeId === singleBar.node.id}
        onMeasureSize={onMeasureSingleBar}
        onEnterSubCanvas={onEnterSubCanvas}
        onSetDeadline={onSetDeadline}
        onToggleSpotlight={onToggleSpotlight}
        onSetShape={onSetShape}
        onGroupIntoFrame={() => onGroupIntoFrame()}
        onTransfer={onTransferNodes ? (id) => onTransferNodes([id]) : undefined}
        onDelete={onDeleteSingleNode}
        portalView={
          singleBar.node.portal
            ? resolvePortalView(singleBar.node.portal, boards, portalRelations)
            : null
        }
        onOpenPortal={onOpenPortal}
        onRebindPortal={onRebindPortal}
        onConvertPortalToCard={onConvertPortalToCard}
        onRestorePortalTrash={onRestorePortalTrash}
        onOpenPortalPickerForNode={onOpenPortalPickerForNode}
      />
    )}

    {multiBarPos && (
      <MultiSelectBar
        barRef={multiBarRef}
        pos={multiBarPos}
        selectedIds={selectedIds}
        onGroupIntoFrame={onGroupIntoFrame}
        onAutoLayoutBatch={onAutoLayoutBatch}
        onAlignNodesBatch={onAlignNodesBatch}
        onWrapNodesIntoParent={onWrapNodesIntoParent}
        onCycleShapeBatch={onCycleShapeBatch}
        onOpenDeadlineBatch={onOpenDeadlineBatch}
        onTransferNodes={onTransferNodes}
        onDeleteNodes={onDeleteNodes}
      />
    )}

    {!isMobile && onFitView && onResetZoom100 && (
      <ViewportHud
        scale={viewport.scale}
        zoomPctRef={zoomPctRef}
        isDrifted={viewportHudState.isDrifted}
        isLost={viewportHudState.isLost}
        onFitView={onFitView}
        onResetZoom100={onResetZoom100}
      />
    )}

    {isMobile && (
      <MobileCardSheet
        selectedNode={singleSelectedNode}
        editingId={editingId}
        showFab={selectedIds.size === 0 && !editingId}
        scale={viewport.scale}
        hasNodes={layer.nodes.length > 0 || (layer.frames?.length ?? 0) > 0}
        hasEdges={
          singleSelectedNode
            ? allEdges.some((e) => e.from === singleSelectedNode.id || e.to === singleSelectedNode.id)
            : false
        }
        isLost={viewportHudState.isLost}
        spotlightNodeId={spotlightNodeId}
        attachedOrbs={attachedOrbs}
        onClickOrb={onClickOrb}
        onStartEdit={onStartEdit}
        onCancelEdit={onCancelEdit}
        onSpawnEditingChild={() => editBranchRef.current?.()}
        onEnterSubCanvas={onEnterSubCanvas}
        onToggleSpotlight={onToggleSpotlight}
        onOpenDeadline={onOpenDeadline}
        onCycleShape={onCycleShape}
        onTransferNode={onTransferNodes ? (id) => onTransferNodes([id]) : undefined}
        onDeleteNode={onDeleteSingleNode}
        onCreateAtCenter={() => {
          const vp = viewportRef.current;
          const pos = findNonOverlappingWorldPos(
            layer.nodes,
            Math.round(-vp.x / vp.scale - 60),
            Math.round(-vp.y / vp.scale - 24),
            undefined,
            24,
            20,
            collectPlacementObstacles(layer)
          );
          onCreateCardAt(pos.x, pos.y);
        }}
        onToggleZoom={() => onToggleMobileZoom?.()}
      />
    )}

    {marquee && (
      <div
        className="df-marquee"
        style={{
          left: marquee.left,
          top: marquee.top,
          width: marquee.right - marquee.left,
          height: marquee.bottom - marquee.top,
        }}
      />
    )}
  </>
);
