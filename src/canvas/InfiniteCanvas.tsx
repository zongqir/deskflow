import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CardNode } from "../../shared/types.js";
import {
  buildFrameMap, computeParallelSpreadMap, formatWorldTransform, isNodeHiddenByCollapsedFrame,
  resolveLayerGeometry, resolveOrbPeekMatchIds, resolvePortalView,
  type BackdropIntent, type CardBoxSize, type Point,
} from "../domain/index.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import type { BranchSide } from "../domain/branchLayout.js";
import type { InfiniteCanvasProps } from "./canvasTypes.js";
import { NodeCard } from "./NodeCard.js";
import { StageFrameLayer } from "./StageFrameLayer.js";
import { EdgeLayer } from "./EdgeLayer.js";
import { CanvasFloatingChrome } from "./CanvasFloatingChrome.js";
import { useCanvasLiveViewport } from "./useCanvasLiveViewport.js";
import { useCanvasBackdrop } from "./useCanvasBackdrop.js";
import { useCanvasViewportGestures, type PinchGestureState } from "./useCanvasViewportGestures.js";
import { useNodeDragSnap } from "./useNodeDragSnap.js";
import { useNodeResize } from "./useNodeResize.js";
import { useEdgeAndFrameDrag } from "./useEdgeAndFrameDrag.js";
import { t } from "../../shared/i18n/index.js";
import {
  computeLiveLinkOverlay,
  computeMultiBarAnchor,
  computeRenderedEdges,
  computeSingleBarState,
  computeViewportHudState,
  DEFAULT_SINGLE_BAR_SIZE,
  isNodeVisibleInFocus,
} from "./canvasGeometry.js";
import { VIEWPORT_CULL_THRESHOLD } from "./viewportCulling.js";
import { useCanvasVisibility } from "./useCanvasVisibility.js";
import { useCanvasSemanticZoom } from "./useCanvasSemanticZoom.js";

export const InfiniteCanvas: React.FC<InfiniteCanvasProps> = ({
  layer,
  viewport,
  viewportRef,
  zoomPctRef,
  smoothPanToRef,
  stageRef,
  emptySlot,
  ui,
  viewOps,
  nodeOps,
  edgeOps,
  frameOps,
}) => {
  const {
    layerAnim, selectedIds, editingId, editOverrideText, newEditingId, focusOnly,
    canvasLens = focusOnly ? "focus" : "all", layerTopology = null,
    spotlightNodeId, spotlightChain, activeOrb, attachedOrbs, poppedId, poppedKind = null,
    aiReviewAddedIds = null, aiReviewUpdatedIds = null,
    hasMasthead = false, isMobile = false, theme = "day",
    disableViewportCulling = false, boards = [], portalRelations = null,
  } = ui;
  const {
    onViewportChange, onSelectIds, onFitView, onResetZoom100, onToggleMobileZoom, onSpaceHeldChange,
  } = viewOps;
  const {
    onStartEdit, onCommitEdit, onCancelEdit, onTabBranch, onToggleReadCheckbox,
    onCreateCardAt, onSpawnFromPort, onCommitMoveNodes, onResizeNode, onPromoteHoverChange,
    onPromoteNodesToAncestor, onAbsorbNodesIntoCard, onSetShape, onCycleShape,
    onCycleShapeBatch, onAutoLayoutBatch, onAlignNodesBatch, onWrapNodesIntoParent,
    onGroupIntoFrame, onToggleSpotlight, onEnterSubCanvas, onDeleteNodes, onTransferNodes,
    onOpenDeadline, onSetDeadline, onOpenDeadlineBatch, onStampNode, onClickOrb, onClearStamp,
    onOpenPortal, onRebindPortal, onConvertPortalToCard, onRestorePortalTrash, onOpenPortalPickerForNode,
  } = nodeOps;
  const {
    onToggleEdge, onUpdateEdgeLabel, onToggleEdgeRouting, onToggleEdgeDashed,
    onBendEdge, onResetEdgeBend, onDeleteEdge,
  } = edgeOps;
  const {
    onMoveFrame, onResizeFrame, onFitFrameToContent, onRenameFrame,
    onSetFrameTint, onToggleFramePinned, onToggleFrameCollapsed, onDeleteFrame,
  } = frameOps;

  const activeOrbRef = useRef(activeOrb);
  const selectedIdsRef = useRef(selectedIds);
  const layerNodesRef = useRef(layer.nodes);
  const layerRef = useRef(layer);
  const resolvedRef = useRef<ReturnType<typeof resolveLayerGeometry>>(null as unknown as ReturnType<typeof resolveLayerGeometry>);
  const abortNodeDragRef = useRef<() => void>(() => {});
  const editBranchRef = useRef<((side?: BranchSide) => void) | null>(null);
  const spaceDownRef = useRef(false);
  const touchPtsRef = useRef<Map<number, Point>>(new Map());
  const pinchRef = useRef<PinchGestureState | null>(null);
  const backdropFrameRef = useRef<((vp: typeof viewport, isMoving: boolean) => void) | null>(null);
  const snapGuidesRef = useRef<SVGGElement | null>(null);
  const stageSizeRef = useRef<{ w: number; h: number }>({ w: 1200, h: 760 });
  const worldNodeHalfSizesRef = useRef<ReadonlyMap<string, { hw: number; hh: number }>>(new Map());
  const parallelSpreadMapRef = useRef<ReadonlyMap<string, Point>>(new Map());

  const lodFlagsProxyRef = useRef<{ hasStages?: boolean; hasZones?: boolean; locked?: boolean }>({});
  const onLodChangeRef = useRef<((lod: "detail" | "macro" | "stage" | "zone") => void) | null>(null);
  const cullingActive = useMemo(() => {
    if (disableViewportCulling) return false;
    const f = layer.frames ?? [];
    if (!f.some((x) => Boolean(x.collapsed))) return layer.nodes.length > VIEWPORT_CULL_THRESHOLD;
    const fb = buildFrameMap(f);
    return layer.nodes.filter((n) => !isNodeHiddenByCollapsedFrame(n, fb)).length > VIEWPORT_CULL_THRESHOLD;
  }, [disableViewportCulling, layer.frames, layer.nodes]);
  const liveVp = useCanvasLiveViewport({
    stageRef, viewport, viewportRef, zoomPctRef, cullingActive,
    lodFlagsRef: lodFlagsProxyRef,
    onZoomLodChange: (next) => onLodChangeRef.current?.(next),
    onCommitViewport: onViewportChange, onLiveViewportFrameRef: backdropFrameRef,
  });

  const clearSelection = useCallback(() => { onSelectIds(new Set()); useUiTransientStore.getState().clearSelectedFrameIds(); }, [onSelectIds]);
  const ef = useEdgeAndFrameDrag({
    stageRef, edgeSvgRef: liveVp.edgeSvgRef, edgeOverlayRef: liveVp.edgeOverlayRef,
    stageSizeRef, worldNodeHalfSizesRef, parallelSpreadMapRef,
    viewportRef, activeOrbRef, layerRef, layerFrames: layer.frames, layerNodesRef, selectedIdsRef, resolvedRef, spaceDownRef, touchPtsRef, pinchRef,
    onClearCardSelection: () => onSelectIds(new Set()), onToggleEdge, onSpawnFromPort, onUpdateEdgeLabel, onBendEdge, onMoveFrame, onResizeFrame, onToggleFrameCollapsed,
  });

  const vpGestures = useCanvasViewportGestures({
    stageRef, layer, viewportRef, externalVersionRef: liveVp.externalVersionRef,
    spaceDownRef, touchPtsRef, pinchRef, selectedIds, editingId,
    editingEdgeId: ef.editingEdgeId, editingFrameId: ef.editingFrameId,
    selectedEdgeId: ef.selectedEdgeId, activeOrb, setSelectedEdgeId: ef.setSelectedEdgeId,
    applyLiveViewport: liveVp.applyLiveViewport, commitViewport: liveVp.commitViewport,
    notifyGestureTakeover: liveVp.notifyGestureTakeover, onSelectIds, onCreateCardAt,
    onEnterSubCanvas, onDeleteEdge, onClearStamp, onSpaceHeldChange,
    onAbortNodeDrag: () => abortNodeDragRef.current(),
  });

  const nodeDrag = useNodeDragSnap({
    stageRef, edgeSvgRef: liveVp.edgeSvgRef, edgeOverlayRef: liveVp.edgeOverlayRef,
    snapGuidesRef, stageSizeRef, worldNodeHalfSizesRef, parallelSpreadMapRef,
    viewportRef, activeOrbRef, selectedIdsRef, layerRef, resolvedRef,
    spaceDownRef, touchPtsRef, pinchRef,
    pinchSessionActiveRef: vpGestures.pinchSessionActiveRef,
    lastTouchTapRef: vpGestures.lastTouchTapRef, setSelectedEdgeId: ef.setSelectedEdgeId,
    applyLiveViewport: liveVp.applyLiveViewport, commitViewport: liveVp.commitViewport,
    notifyGestureTakeover: liveVp.notifyGestureTakeover,
    onSelectIds, onStampNode, onStartEdit, onCommitMoveNodes, onMoveFrame,
    onPromoteHoverChange, onPromoteNodesToAncestor, onAbsorbNodesIntoCard,
  });

  const nodeResize = useNodeResize({
    viewportRef, activeOrbRef, spaceDownRef, touchPtsRef, pinchRef, onResizeNode,
  });

  const handleNodeDoubleClick = useCallback(
    (e: React.MouseEvent, n: CardNode) => {
      e.stopPropagation();
      if (!activeOrbRef.current) onStartEdit(n.id);
    },
    [onStartEdit]
  );

  const handleDeleteSingleNode = useCallback((id: string) => onDeleteNodes([id]), [onDeleteNodes]);
  const nodeMap = useMemo(() => new Map(layer.nodes.map((n) => [n.id, n])), [layer.nodes]);
  const measuredSizes = useMemo(() => {
    const map = new Map<string, CardBoxSize>();
    vpGestures.worldNodeHalfSizes.forEach((sz, id) => {
      map.set(id, { w: sz.hw * 2, h: sz.hh * 2 });
    });
    return map;
  }, [vpGestures.worldNodeHalfSizes]);
  const resolved = useMemo(
    () => resolveLayerGeometry(layer, measuredSizes),
    [layer, measuredSizes]
  );
  const backdropIntent: BackdropIntent = editingId
    ? "editing"
    : nodeDrag.draggingNodeIds.size > 0 || Boolean(ef.draggingFrameId) || Boolean(vpGestures.marquee)
      ? "dragging"
      : "normal";
  const backdrop = useCanvasBackdrop({
    stageRef, viewportRef, stageSize: liveVp.stageSize, theme, isSubCanvas: hasMasthead,
    isMobile, intent: backdropIntent, nodes: layer.nodes, frames: layer.frames ?? [], measuredSizes,
    spotlightNodeId, spotlightChain,
  });
  const parallelSpreadMap = useMemo(
    () => computeParallelSpreadMap(layer, resolved.allEdges, resolved.rects),
    [layer, resolved.allEdges, resolved.rects]
  );
  const selectedFrameIds = useUiTransientStore((s) => s.selectedFrameIds);
  const isMultiSelect = selectedIds.size + selectedFrameIds.size > 1;
  const { stageSize } = liveVp;
  const [singleBarSize, setSingleBarSize] = useState(DEFAULT_SINGLE_BAR_SIZE);
  const singleSelectedNode = useMemo(() => {
    if (selectedIds.size !== 1 || selectedFrameIds.size > 0) return null;
    const onlyId = selectedIds.values().next().value;
    return onlyId ? (nodeMap.get(onlyId) ?? null) : null;
  }, [nodeMap, selectedFrameIds.size, selectedIds]);

  const singleBar = useMemo(
    () =>
      computeSingleBarState({
        node: singleSelectedNode,
        suppressed:
          isMobile || Boolean(editingId) || Boolean(ef.editingFrameId) || nodeDrag.draggingNodeIds.size > 0 ||
          Boolean(ef.draggingFrameId) || Boolean(ef.liveLink) || Boolean(vpGestures.marquee) ||
          Boolean(nodeResize.resizingNodeId),
        resolvedRects: resolved.rects, viewport, stageSize,
        worldNodeHalfSizes: vpGestures.worldNodeHalfSizes, barSize: singleBarSize,
      }),
    [
      editingId, ef.draggingFrameId, ef.editingFrameId, ef.liveLink, isMobile, nodeDrag.draggingNodeIds.size,
      nodeResize.resizingNodeId, resolved.rects, singleBarSize, singleSelectedNode, stageSize,
      viewport, vpGestures.marquee, vpGestures.worldNodeHalfSizes,
    ]
  );

  const multiBarPos = useMemo(() => {
    if (!isMultiSelect || editingId || nodeDrag.draggingNodeIds.size > 0 || Boolean(ef.draggingFrameId) || vpGestures.marquee) return null;
    return computeMultiBarAnchor({
      selectedIds, selectedFrameIds, nodeMap, resolvedRects: resolved.rects, resolvedFrameRects: resolved.frameRects,
      viewport, stageSize, worldNodeHalfSizes: vpGestures.worldNodeHalfSizes,
    });
  }, [editingId, ef.draggingFrameId, isMultiSelect, nodeDrag.draggingNodeIds.size, nodeMap, resolved.frameRects, resolved.rects, selectedFrameIds, selectedIds, stageSize, viewport, vpGestures.marquee, vpGestures.worldNodeHalfSizes]);

  useLayoutEffect(() => {
    activeOrbRef.current = activeOrb;
    selectedIdsRef.current = selectedIds;
    layerNodesRef.current = layer.nodes;
    layerRef.current = layer;
    resolvedRef.current = resolved;
    stageSizeRef.current = stageSize;
    worldNodeHalfSizesRef.current = vpGestures.worldNodeHalfSizes;
    parallelSpreadMapRef.current = parallelSpreadMap;
    abortNodeDragRef.current = nodeDrag.abortNodeDrag;
    liveVp.syncFloatingBars(singleBar?.anchor ?? null, multiBarPos);
    backdropFrameRef.current = backdrop.drawLiveViewport;
    if (selectedFrameIds.size > 0) {
      const liveIds = new Set((layer.frames ?? []).map((f) => f.id));
      const kept = Array.from(selectedFrameIds).filter((id) => liveIds.has(id));
      if (kept.length !== selectedFrameIds.size) useUiTransientStore.getState().setSelectedFrameIds(new Set(kept));
    }
    if (smoothPanToRef) smoothPanToRef.current = liveVp.animateViewportTo;
  });

  const { fitInsets, visibleNodes, visibleEdges } = useCanvasVisibility({
    stageRef, stageSize, hasMasthead, isMobile, layer, nodeMap, allEdges: resolved.allEdges,
    resolvedRects: resolved.rects, viewport, selectedIds, editingId, poppedId,
    absorbTargetId: nodeDrag.absorbTargetId, draggingNodeIds: nodeDrag.draggingNodeIds, draggingFrameId: ef.draggingFrameId,
    liveLink: ef.liveLink, spotlightNodeId, spotlightChain,
    selectedEdgeId: ef.selectedEdgeId, editingEdgeId: ef.editingEdgeId, draggingEdgeId: ef.draggingEdgeId,
    disableViewportCulling,
  });
  const portalViews = useMemo(() => {
    const m = new Map<string, ReturnType<typeof resolvePortalView>>();
    for (const n of layer.nodes) if (n.portal) m.set(n.id, resolvePortalView(n.portal, boards, portalRelations));
    return m;
  }, [boards, layer.nodes, portalRelations]);
  const semantic = useCanvasSemanticZoom({
    layer, nodeMap, visibleEdges, resolvedRects: resolved.rects, resolvedFrameRects: resolved.frameRects,
    viewport, stageSize, editingId, spotlightChain, isMobile, onSelectClear: clearSelection, worldNodeHalfSizes: vpGestures.worldNodeHalfSizes,
  });
  lodFlagsProxyRef.current = semantic.lodFlagsRef.current;
  onLodChangeRef.current = semantic.setZoomLod;
  const handleFocusStageFrame = useMemo(
    () => semantic.createFocusFrameHandler(liveVp.animateViewportTo),
    [liveVp.animateViewportTo, semantic]
  );

  const rawOrbPeekKind = useUiTransientStore((s) => s.orbPeekKind);
  const kbLinkSourceId = useUiTransientStore((s) => s.kbLinkSourceId);
  const kbLinkTargetId = useUiTransientStore((s) => s.kbLinkTargetId);
  const effectiveLiveLink =
    ef.liveLink ??
    (kbLinkSourceId && kbLinkTargetId
      ? {
          fromId: kbLinkSourceId,
          side: "right" as const,
          toScreen: { x: 0, y: 0 },
          hoveredId: kbLinkTargetId,
          hoveredSide: null,
          spawnReady: false,
        }
      : null);
  const orbPeekEligible =
    !isMobile &&
    !activeOrb &&
    selectedIds.size === 0 &&
    !editingId &&
    !spotlightChain &&
    nodeDrag.draggingNodeIds.size === 0 &&
    !ef.draggingFrameId &&
    !ef.draggingEdgeId &&
    !ef.liveLink;
  const orbPeekMatchIds = useMemo(
    () => (orbPeekEligible ? resolveOrbPeekMatchIds(layer.nodes, rawOrbPeekKind) : null),
    [layer.nodes, orbPeekEligible, rawOrbPeekKind]
  );

  const renderedEdges = useMemo(
    () =>
      computeRenderedEdges({
        layer, edges: semantic.filteredDetailEdges, nodeMap, resolvedRects: resolved.rects, viewport,
        stageSize, worldNodeHalfSizes: vpGestures.worldNodeHalfSizes, zoomLod: semantic.zoomLod,
        dragPositions: null, frameMovePreview: null,
        bendPreview: ef.bendPreview, parallelSpreadMap, focusOnly, canvasLens, layerTopology, spotlightChain,
        orbPeekMatchIds,
      }),
    [
      canvasLens, ef.bendPreview, focusOnly, layer, layerTopology,
      nodeMap, orbPeekMatchIds, parallelSpreadMap, resolved.rects, semantic.filteredDetailEdges, semantic.zoomLod,
      spotlightChain, stageSize, viewport, vpGestures.worldNodeHalfSizes,
    ]
  );

  const liveOverlay = computeLiveLinkOverlay({
    liveLink: effectiveLiveLink, nodeMap, resolvedRects: resolved.rects, viewport, stageSize,
    worldNodeHalfSizes: vpGestures.worldNodeHalfSizes,
    dragPositions: null, frameMovePreview: null,
  });

  const viewportHudState = useMemo(
    () =>
      computeViewportHudState({
        layer, spotlightNodeId, spotlightChain, viewport, stageSize, hasMasthead, measuredSizes,
        insets: fitInsets,
      }),
    [fitInsets, hasMasthead, layer, measuredSizes, spotlightChain, spotlightNodeId, stageSize, viewport]
  );

  const ambientMode = spotlightChain
    ? "spotlight"
    : orbPeekMatchIds
      ? "focus"
      : canvasLens === "frontier" && layerTopology?.hasDependencyFlow
        ? "frontier"
        : focusOnly
          ? "focus"
          : "none";
  const stageClass = [
    "df-stage",
    hasMasthead ? "is-subcanvas" : "",
    vpGestures.marqueeModDown && !vpGestures.spaceDown && !vpGestures.isPanning && !activeOrb ? "marquee-ready" : "",
    vpGestures.spaceDown && !vpGestures.isPanning ? "pan-ready" : "",
    vpGestures.isPanning ? "panning" : "",
    activeOrb ? "stamp-cursor" : "",
    layerAnim === "in" ? "df-layer-anim-in" : "",
    layerAnim === "out" ? "df-layer-anim-out" : "",
    layerAnim === "fade" ? "df-layer-anim-fade" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      ref={stageRef}
      className={stageClass}
      data-backdrop-theme={theme}
      data-ambient-mode={ambientMode}
      data-orb-peek={orbPeekMatchIds ? (rawOrbPeekKind ?? undefined) : undefined}
      onContextMenu={vpGestures.handleStageContextMenu}
      onPointerDownCapture={vpGestures.handleTouchCaptureDown}
      onPointerMoveCapture={vpGestures.handleTouchCaptureMove}
      onPointerUpCapture={vpGestures.handleTouchCaptureEnd}
      onPointerCancelCapture={vpGestures.handleTouchCaptureEnd}
      onPointerDown={vpGestures.handleStagePointerDown}
      onDoubleClick={vpGestures.handleStageDoubleClick}
    >
      <canvas
        ref={backdrop.backdropCanvasRef}
        className="df-stage-grid"
        data-testid="canvas-backdrop"
        aria-hidden="true"
      />
      <div ref={backdrop.offscreenGlowRef} className="df-stage-offscreen-glow" aria-hidden="true" />
      <div ref={backdrop.ambientRef} className="df-stage-ambient" data-testid="canvas-ambient" aria-hidden="true" />
      {!emptySlot && layer.nodes.length === 0 && (layer.frames?.length ?? 0) === 0 && (
        <div className="df-empty-hint">{isMobile ? t("canvas.emptyMobile") : t("canvas.emptyDesktop")}</div>
      )}

      <div className="df-stage-scene">
        <StageFrameLayer
          layer={layer} frames={layer.frames ?? []} resolvedFrameRects={resolved.frameRects}
          viewport={viewport} stageSize={stageSize} cullingActive={cullingActive} framesWorldRef={liveVp.framesWorldRef} dimmed={Boolean(spotlightChain)}
          draggingFrameId={ef.draggingFrameId} resizingFrameId={ef.frameResizePreview?.frameId ?? null}
          dropHoverFrameId={nodeDrag.hoveredFrameId ?? ef.frameDropHoverId} frameResizePreview={ef.frameResizePreview}
          editingFrameId={ef.editingFrameId} frameDraft={ef.frameDraft}
          onStartRename={(frame) => { ef.setEditingFrameId(frame.id); ef.setFrameDraft(frame.title); }}
          onDraftChange={ef.setFrameDraft}
          onCommitRename={(frameId, prevTitle) => { const next = ef.frameDraft.trim(); if (next !== prevTitle.trim()) onRenameFrame(frameId, next); ef.setEditingFrameId(null); }}
          onCancelRename={() => ef.setEditingFrameId(null)}
          onFrameBarDown={ef.handleFrameBarDown} onFrameResizeDown={ef.handleFrameResizeDown}
          onFitFrameToContent={onFitFrameToContent} onSetFrameTint={onSetFrameTint}
          onToggleFramePinned={onToggleFramePinned} onToggleFrameCollapsed={onToggleFrameCollapsed}
          onFocusFrame={handleFocusStageFrame} onDeleteFrame={onDeleteFrame}
        />

      <EdgeLayer
        renderedEdges={renderedEdges} renderedMacroEdges={semantic.renderedMacroEdges}
        liveCurvePath={liveOverlay.path} liveGhost={liveOverlay.ghost}
        viewport={viewport} stageSize={stageSize} edgeSvgRef={liveVp.edgeSvgRef}
        edgeOverlayRef={liveVp.edgeOverlayRef} snapGuidesRef={snapGuidesRef}
        selectedEdgeId={ef.selectedEdgeId} draggingEdgeId={ef.draggingEdgeId}
        editingEdgeId={ef.editingEdgeId} edgeDraft={ef.edgeDraft}
        onSelectEdge={ef.setSelectedEdgeId} onClearCardSelection={clearSelection}
        onOpenEdgeLabelEdit={ef.openEdgeLabelEdit} onEdgeDraftChange={ef.setEdgeDraft}
        onCommitEdgeLabel={ef.commitEdgeLabel} onCancelEdgeLabel={() => ef.setEditingEdgeId(null)}
        onEdgeHandleDown={ef.handleEdgeHandleDown} onToggleEdgeRouting={onToggleEdgeRouting}
        onToggleEdgeDashed={onToggleEdgeDashed} onResetEdgeBend={onResetEdgeBend}
        onDeleteEdge={onDeleteEdge}
      />

      <div
        ref={liveVp.nodesWorldRef}
        className="df-world df-nodes-world"
        style={{ transform: formatWorldTransform(viewport, false) }}
      >
        {visibleNodes.map((node) => {
          const derivedRect = resolved.rects.get(node.id);
          const overridePos = derivedRect ? { x: derivedRect.left, y: derivedRect.top } : undefined;
          return (
            <NodeCard
              key={node.id}
              node={node}
              overrideX={overridePos?.x}
              overrideY={overridePos?.y}
              selected={selectedIds.has(node.id)}
              multiSelected={isMultiSelect && selectedIds.has(node.id)}
              dragging={nodeDrag.draggingNodeIds.has(node.id)}
              resizingW={nodeResize.resizingNodeId === node.id}
              resizingInitialW={nodeResize.resizingNodeId === node.id ? nodeResize.resizingInitialW : null}
              editing={editingId === node.id}
              overrideText={editingId === node.id ? editOverrideText : null}
              isNew={newEditingId === node.id}
              dimmed={
                orbPeekMatchIds
                  ? !orbPeekMatchIds.has(node.id)
                  : !isNodeVisibleInFocus(node, focusOnly, spotlightChain, canvasLens, layerTopology)
              }
              topologyInfo={layerTopology?.byId.get(node.id) ?? null}
              showFrontierGate={canvasLens === "frontier" && !spotlightChain}
              dropTarget={ef.liveLink?.hoveredId === node.id || kbLinkTargetId === node.id}
              dropSide={ef.liveLink?.hoveredId === node.id ? ef.liveLink.hoveredSide : null}
              linkSourceSide={ef.liveLink?.fromId === node.id ? ef.liveLink.side : null}
              absorbTarget={nodeDrag.absorbTargetId === node.id}
              spotlightAnchor={spotlightNodeId === node.id}
              popped={poppedId === node.id}
              poppedKind={poppedId === node.id ? poppedKind : null}
              aiReviewStatus={
                aiReviewAddedIds?.has(node.id)
                  ? "added"
                  : aiReviewUpdatedIds?.has(node.id)
                    ? "updated"
                    : null
              }
              isMobile={isMobile}
              inFrame={Boolean(node.frameId)}
              frameDepth={node.frameId ? semantic.frameDepthById.get(node.frameId) : undefined}
              portalView={node.portal ? (portalViews.get(node.id) ?? null) : null}
              tabBranchRef={editingId === node.id ? editBranchRef : undefined}
              onOpenPortal={onOpenPortal}
              onPointerDown={nodeDrag.handleNodePointerDown}
              onDoubleClick={handleNodeDoubleClick}
              onLinkPortDown={ef.handleLinkPortDown}
              onResizeWidthDown={!activeOrb && onResizeNode ? nodeResize.handleResizePointerDown : undefined}
              onResetWidth={!activeOrb && onResizeNode ? nodeResize.handleResetWidth : undefined}
              onEnterSubCanvas={onEnterSubCanvas}
              onOpenDeadline={onOpenDeadline}
              onCommitEdit={onCommitEdit}
              onCancelEdit={onCancelEdit}
              onTabBranch={onTabBranch}
              onToggleReadCheckbox={onToggleReadCheckbox}
            />
          );
        })}
        </div>
      </div>

      {emptySlot}

      <CanvasFloatingChrome
        layer={layer} allEdges={resolved.allEdges} viewport={viewport} viewportRef={viewportRef}
        stageSize={stageSize} zoomPctRef={zoomPctRef} isMobile={isMobile}
        selectedIds={selectedIds} singleSelectedNode={singleSelectedNode} editingId={editingId}
        spotlightNodeId={spotlightNodeId} attachedOrbs={attachedOrbs}
        singleBar={semantic.isSemanticOverview ? null : singleBar}
        multiBarPos={semantic.isSemanticOverview ? null : multiBarPos}
        viewportHudState={viewportHudState} marquee={vpGestures.marquee}
        singleBarRef={liveVp.singleBarRef} singleBarSizeRef={liveVp.singleBarSizeRef}
        multiBarRef={liveVp.multiBarRef} editBranchRef={editBranchRef}
        onMeasureSingleBar={setSingleBarSize} onFitView={onFitView} onResetZoom100={onResetZoom100}
        onToggleMobileZoom={onToggleMobileZoom} onClickOrb={onClickOrb} onStartEdit={onStartEdit} onCancelEdit={onCancelEdit}
        onEnterSubCanvas={onEnterSubCanvas} onSetDeadline={onSetDeadline} onOpenDeadline={onOpenDeadline}
        onOpenDeadlineBatch={onOpenDeadlineBatch} onToggleSpotlight={onToggleSpotlight}
        onSetShape={onSetShape} onCycleShape={onCycleShape} onCycleShapeBatch={onCycleShapeBatch}
        onGroupIntoFrame={onGroupIntoFrame} onAutoLayoutBatch={onAutoLayoutBatch}
        onAlignNodesBatch={onAlignNodesBatch} onWrapNodesIntoParent={onWrapNodesIntoParent}
        onDeleteSingleNode={handleDeleteSingleNode} onDeleteNodes={onDeleteNodes}
        onTransferNodes={onTransferNodes} onCreateCardAt={onCreateCardAt}
        boards={boards} portalRelations={portalRelations} onOpenPortal={onOpenPortal}
        onRebindPortal={onRebindPortal} onConvertPortalToCard={onConvertPortalToCard}
        onRestorePortalTrash={onRestorePortalTrash} onOpenPortalPickerForNode={onOpenPortalPickerForNode}
      />
    </div>
  );
};
