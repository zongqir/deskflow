import React from "react";
import type { BoardRelationsResponse, BoardSummary, CanvasLayer, CardNode, EdgeItem, OrbKind, ViewportState } from "../../shared/types.js";
import type { BranchSide } from "../domain/branchLayout.js";
import {
  canNodeFoldBranch,
  collectPlacementObstacles,
  findNonOverlappingWorldPos,
  getVisiblePlacementNodes,
  resolvePortalView,
  type NodeFoldState,
  type Point,
} from "../domain/index.js";
import type { InfiniteCanvasNodeOps, InfiniteCanvasViewOps } from "./canvasTypes.js";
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
  onDeleteSingleNode: (id: string) => void;
  viewOps: InfiniteCanvasViewOps;
  nodeOps: InfiniteCanvasNodeOps;
  nodeFold?: NodeFoldState;
  boards?: BoardSummary[];
  portalRelations?: BoardRelationsResponse | null;
}

export const CanvasFloatingChrome: React.FC<CanvasFloatingChromeProps> = ({
  layer, allEdges, viewport, viewportRef, stageSize, zoomPctRef, isMobile,
  selectedIds, singleSelectedNode, editingId, spotlightNodeId, attachedOrbs,
  singleBar, multiBarPos, viewportHudState, marquee,
  singleBarRef, singleBarSizeRef, multiBarRef, editBranchRef,
  onMeasureSingleBar, onDeleteSingleNode, viewOps, nodeOps, nodeFold,
  boards = [], portalRelations = null,
}) => {
  const singleBranchFolded = Boolean(
    singleSelectedNode && nodeFold?.statsByCollapsedId.has(singleSelectedNode.id)
  );
  const singleCanFold = Boolean(
    singleSelectedNode &&
      !singleSelectedNode.portal &&
      (singleBranchFolded || canNodeFoldBranch(layer, singleSelectedNode.id))
  );
  return (
  <>
    {singleBar && (
      <NodeActionBar
        barRef={singleBarRef}
        sizeRef={singleBarSizeRef}
        node={singleBar.node}
        layout={singleBar.layout}
        stageWidth={stageSize.w}
        hasEdges={allEdges.some((e) => e.from === singleBar.node.id || e.to === singleBar.node.id)}
        canFold={singleCanFold}
        branchFolded={singleBranchFolded}
        spotlightAnchor={spotlightNodeId === singleBar.node.id}
        onMeasureSize={onMeasureSingleBar}
        onEnterSubCanvas={nodeOps.onEnterSubCanvas}
        onSetDeadline={nodeOps.onSetDeadline}
        onToggleSpotlight={nodeOps.onToggleSpotlight}
        onToggleFold={nodeOps.onToggleNodeCollapsed}
        onSetShape={nodeOps.onSetShape}
        onGroupIntoFrame={() => nodeOps.onGroupIntoFrame()}
        onTransfer={nodeOps.onTransferNodes ? (id) => nodeOps.onTransferNodes?.([id]) : undefined}
        onDelete={onDeleteSingleNode}
        portalView={
          singleBar.node.portal
            ? resolvePortalView(singleBar.node.portal, boards, portalRelations)
            : null
        }
        onOpenPortal={nodeOps.onOpenPortal}
        onRebindPortal={nodeOps.onRebindPortal}
        onConvertPortalToCard={nodeOps.onConvertPortalToCard}
        onRestorePortalTrash={nodeOps.onRestorePortalTrash}
        onOpenPortalPickerForNode={nodeOps.onOpenPortalPickerForNode}
      />
    )}

    {multiBarPos && (
      <MultiSelectBar
        barRef={multiBarRef}
        pos={multiBarPos}
        selectedIds={selectedIds}
        onGroupIntoFrame={nodeOps.onGroupIntoFrame}
        onAutoLayoutBatch={nodeOps.onAutoLayoutBatch}
        onAlignNodesBatch={nodeOps.onAlignNodesBatch}
        onWrapNodesIntoParent={nodeOps.onWrapNodesIntoParent}
        onCycleShapeBatch={nodeOps.onCycleShapeBatch}
        onOpenDeadlineBatch={nodeOps.onOpenDeadlineBatch}
        onTransferNodes={nodeOps.onTransferNodes}
        onDeleteNodes={nodeOps.onDeleteNodes}
      />
    )}

    {!isMobile && viewOps.onFitView && viewOps.onResetZoom100 && (
      <ViewportHud
        scale={viewport.scale}
        zoomPctRef={zoomPctRef}
        isDrifted={viewportHudState.isDrifted}
        isLost={viewportHudState.isLost}
        onFitView={viewOps.onFitView}
        onResetZoom100={viewOps.onResetZoom100}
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
        canFold={singleCanFold}
        branchFolded={singleBranchFolded}
        isLost={viewportHudState.isLost}
        spotlightNodeId={spotlightNodeId}
        attachedOrbs={attachedOrbs}
        onClickOrb={nodeOps.onClickOrb}
        onStartEdit={nodeOps.onStartEdit}
        onCancelEdit={nodeOps.onCancelEdit}
        onSpawnEditingChild={() => editBranchRef.current?.()}
        onEnterSubCanvas={nodeOps.onEnterSubCanvas}
        onToggleSpotlight={nodeOps.onToggleSpotlight}
        onToggleFold={nodeOps.onToggleNodeCollapsed}
        onOpenDeadline={nodeOps.onOpenDeadline}
        onCycleShape={nodeOps.onCycleShape}
        onTransferNode={nodeOps.onTransferNodes ? (id) => nodeOps.onTransferNodes?.([id]) : undefined}
        onDeleteNode={onDeleteSingleNode}
        onCreateAtCenter={() => {
          const vp = viewportRef.current;
          const pos = findNonOverlappingWorldPos(
            getVisiblePlacementNodes(layer),
            Math.round(-vp.x / vp.scale - 60),
            Math.round(-vp.y / vp.scale - 24),
            undefined,
            24,
            20,
            collectPlacementObstacles(layer)
          );
          nodeOps.onCreateCardAt(pos.x, pos.y);
        }}
        onToggleZoom={() => viewOps.onToggleMobileZoom?.()}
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
};
