import { useCallback, useRef } from "react";
import type { Board, CanvasLayer, ViewportState } from "../../shared/types.js";
import { t } from "../../shared/i18n/index.js";
import {
  collectCausalChain,
  computeCenterAtScaleViewport,
  computeDesktopZoomResetTarget,
  computeFitViewport,
  computeMobileZoomToggleTarget,
  computeSpotlightViewport,
  resolveLayerChain,
  resolveNodeFoldState,
  updateLayerAtPath,
  type CardBoxSize,
  type SmoothPanToFn,
} from "../domain/index.js";
import { useWorkspaceUiStore } from "../store/useWorkspaceUiStore.js";
import { useKbNavigationActions } from "./useKbNavigationActions.js";
import {
  getLiveStageSize,
  measureFitSafeInsets,
} from "./viewFitHelpers.js";

export { measureFitSafeInsets };

export interface UseViewActionsParams {
  boardRef: React.MutableRefObject<Board | null>;
  stageRef: React.RefObject<HTMLDivElement | null>;
  smoothPanToRef: React.MutableRefObject<SmoothPanToFn | null>;
  preSpotlightVpRef: React.MutableRefObject<ViewportState | null>;
  path: string[];
  currentLayer: CanvasLayer;
  viewportRef: React.MutableRefObject<ViewportState>;
  selectedIds: Set<string>;
  focusOnly: boolean;
  spotlightNodeId: string | null;
  spotlightChain: { nodeIds: Set<string>; edgeIds: Set<string> } | null;
  mutateBoard: (updater: (draft: Board) => Board) => void;
  onViewportChange: (vp: ViewportState) => void;
}

export function useViewActions({
  boardRef,
  stageRef,
  smoothPanToRef,
  preSpotlightVpRef,
  path,
  currentLayer,
  viewportRef,
  selectedIds,
  focusOnly,
  spotlightNodeId,
  spotlightChain,
  mutateBoard,
  onViewportChange,
}: UseViewActionsParams) {
  const measureCurrentLayerBoxes = useCallback((): Map<string, CardBoxSize> => {
    const sizes = new Map<string, CardBoxSize>();
    const stageEl = stageRef.current;
    if (!stageEl) return sizes;
    stageEl.querySelectorAll<HTMLElement>("[data-node-id]").forEach((el) => {
      const id = el.dataset.nodeId;
      if (id && el.offsetWidth > 0 && el.offsetHeight > 0) {
        sizes.set(id, { w: el.offsetWidth, h: el.offsetHeight });
      }
    });
    return sizes;
  }, [stageRef]);

  const glideToViewport = useCallback(
    (target: ViewportState, durationMs?: number) => {
      if (smoothPanToRef.current) {
        smoothPanToRef.current(target, durationMs);
      } else {
        onViewportChange(target);
      }
    },
    [onViewportChange, smoothPanToRef]
  );

  const getFitTargets = useCallback(() => {
    const { w, h } = getLiveStageSize(stageRef);
    const hasMasthead = path.length > 0;
    const measuredSizes = measureCurrentLayerBoxes();
    const insets = measureFitSafeInsets(stageRef.current, hasMasthead);
    const hiddenNodeIds = resolveNodeFoldState(currentLayer).hiddenNodeIds;
    const activeNodes = spotlightChain
      ? currentLayer.nodes.filter((n) => spotlightChain.nodeIds.has(n.id) && !hiddenNodeIds.has(n.id))
      : currentLayer.nodes;
    const anchorNode = spotlightNodeId
      ? currentLayer.nodes.find((n) => n.id === spotlightNodeId) ?? null
      : null;
    const activeFrames = spotlightChain ? [] : (currentLayer.frames ?? []);
    return { w, h, hasMasthead, measuredSizes, insets, hiddenNodeIds, activeNodes, anchorNode, activeFrames };
  }, [currentLayer, measureCurrentLayerBoxes, path.length, spotlightChain, spotlightNodeId, stageRef]);

  const handleFitView = useCallback(() => {
    const { w, h, hasMasthead, measuredSizes, insets, hiddenNodeIds, activeNodes, anchorNode, activeFrames } =
      getFitTargets();
    const fitted = spotlightChain
      ? computeSpotlightViewport(activeNodes, anchorNode, w, h, hasMasthead, {
          measuredSizes,
          insets,
          hiddenNodeIds,
        })
      : computeFitViewport(activeNodes, w, h, hasMasthead, activeFrames, "fit", {
          measuredSizes,
          insets,
          hiddenNodeIds,
        });
    glideToViewport(fitted, spotlightChain ? undefined : 210);
  }, [getFitTargets, glideToViewport, spotlightChain]);

  const handleResetZoom100 = useCallback(() => {
    const { w, h, hasMasthead, measuredSizes, insets, hiddenNodeIds, activeNodes, activeFrames } = getFitTargets();
    const fitView = computeFitViewport(activeNodes, w, h, hasMasthead, activeFrames, "fit", {
      measuredSizes,
      insets,
      hiddenNodeIds,
    });
    const center100View = computeCenterAtScaleViewport(
      activeNodes,
      w,
      h,
      1,
      hasMasthead,
      activeFrames,
      { measuredSizes, insets, hiddenNodeIds }
    );
    glideToViewport(
      computeDesktopZoomResetTarget(viewportRef.current, fitView, center100View),
      210
    );
  }, [getFitTargets, glideToViewport, viewportRef]);

  const handleToggleMobileZoom = useCallback(() => {
    const { w, h, hasMasthead, measuredSizes, insets, hiddenNodeIds, activeNodes, anchorNode, activeFrames } =
      getFitTargets();
    const fitAll = computeFitViewport(activeNodes, w, h, hasMasthead, activeFrames, "fit", {
      measuredSizes,
      insets,
      hiddenNodeIds,
    });
    const readable = spotlightChain
      ? computeSpotlightViewport(activeNodes, anchorNode, w, h, hasMasthead, {
          measuredSizes,
          insets,
          hiddenNodeIds,
        })
      : computeFitViewport(activeNodes, w, h, hasMasthead, activeFrames, "readable", {
          measuredSizes,
          insets,
          hiddenNodeIds,
        });
    glideToViewport(computeMobileZoomToggleTarget(viewportRef.current, fitAll, readable), 210);
  }, [getFitTargets, glideToViewport, spotlightChain, viewportRef]);

  const handleToggleSpotlight = useCallback(
    (nodeId: string) => {
      const ui = useWorkspaceUiStore.getState();
      if (spotlightNodeId === nodeId) {
        ui.setSpotlightNodeId(null);
        if (preSpotlightVpRef.current) {
          glideToViewport(preSpotlightVpRef.current);
          preSpotlightVpRef.current = null;
        }
        return;
      }
      if (!spotlightNodeId) {
        preSpotlightVpRef.current = { ...viewportRef.current };
      }
      ui.setFocusOnly(false);
      ui.setSpotlightNodeId(nodeId);
      ui.selectSingleNode(nodeId);
      const chain = collectCausalChain(currentLayer, nodeId);
      const hiddenNodeIds = resolveNodeFoldState(currentLayer).hiddenNodeIds;
      const litNodes = currentLayer.nodes.filter((n) => chain.nodeIds.has(n.id) && !hiddenNodeIds.has(n.id));
      const anchorNode = currentLayer.nodes.find((n) => n.id === nodeId) ?? null;
      const hasMasthead = path.length > 0;
      const { w, h } = getLiveStageSize(stageRef);
      const measuredSizes = measureCurrentLayerBoxes();
      const insets = measureFitSafeInsets(stageRef.current, hasMasthead, {
        reserveSpotlightPill: true,
      });
      glideToViewport(
        computeSpotlightViewport(litNodes, anchorNode, w, h, hasMasthead, {
          measuredSizes,
          insets,
        })
      );
    },
    [
      currentLayer,
      glideToViewport,
      measureCurrentLayerBoxes,
      path.length,
      preSpotlightVpRef,
      spotlightNodeId,
      stageRef,
      viewportRef,
    ]
  );

  const exitSpotlight = useCallback(() => {
    if (!spotlightNodeId) return;
    useWorkspaceUiStore.getState().setSpotlightNodeId(null);
    if (preSpotlightVpRef.current) {
      glideToViewport(preSpotlightVpRef.current);
      preSpotlightVpRef.current = null;
    }
  }, [glideToViewport, preSpotlightVpRef, spotlightNodeId]);

  const layoutBusyRef = useRef(false);
  const pathRef = useRef(path);
  pathRef.current = path;

  const kbNav = useKbNavigationActions({
    boardRef,
    stageRef,
    smoothPanToRef,
    path,
    currentLayer,
    viewportRef,
    selectedIds,
    focusOnly,
    spotlightChain,
    measureCurrentLayerBoxes,
    setSelectedIds: useWorkspaceUiStore.getState().setSelectedIds,
    onViewportChange,
    showToast: useWorkspaceUiStore.getState().showToast,
  });

  const runAutoLayout = useCallback(
    async (explicitIds?: string[]) => {
      if (layoutBusyRef.current) return;
      const { showToast, selectedFrameIds } = useWorkspaceUiStore.getState();
      let resolveAutoLayoutTargetsFn: typeof import("../domain/pinnedFrameLayout.js").resolveAutoLayoutTargets;
      try {
        ({ resolveAutoLayoutTargets: resolveAutoLayoutTargetsFn } = await import("../domain/pinnedFrameLayout.js"));
      } catch {
        showToast(t("toast.layoutLoadFailed"));
        return;
      }
      const resolvedTargets = resolveAutoLayoutTargetsFn(
        currentLayer,
        explicitIds,
        selectedIds,
        selectedFrameIds
      );
      if (resolvedTargets.kind === "insufficient") {
        showToast(t("toast.layoutNeedTwoSel"));
        return;
      }
      const targetSet = resolvedTargets.kind === "partial" ? resolvedTargets.targetSet : undefined;
      const isPartial = Boolean(targetSet && targetSet.size < currentLayer.nodes.length);

      if (!isPartial && currentLayer.nodes.length < 2) {
        showToast(t("toast.layoutNeedTwoLayer"));
        return;
      }

      const startBoardId = boardRef.current?.id ?? null;
      const startPath = [...path];
      const startPathKey = startPath.join("/");
      const boxes = measureCurrentLayerBoxes();
      const workingLayer = structuredClone(currentLayer);

      layoutBusyRef.current = true;
      let changed: boolean;
      try {
        const { autoLayoutLayer, ElkUnavailableError } = await import("../domain/autoLayout.js");
        try {
          changed = await autoLayoutLayer(workingLayer, boxes, targetSet);
        } catch (err) {
          if (err instanceof ElkUnavailableError) {
            showToast(t("toast.layoutOfflineElk"));
          } else {
            showToast(t("toast.layoutFailed"));
          }
          return;
        }
      } catch {
        showToast(t("toast.layoutLoadFailed"));
        return;
      } finally {
        layoutBusyRef.current = false;
      }

      if (!changed) {
        if (!isPartial && currentLayer.frames?.some((f) => f.pinned)) {
          showToast(t("toast.layoutAllPinned"));
        }
        return;
      }
      if (boardRef.current?.id !== startBoardId || pathRef.current.join("/") !== startPathKey) {
        return;
      }

      const nextNodesById = new Map(workingLayer.nodes.map((n) => [n.id, n]));
      const frameMap = new Map((workingLayer.frames ?? []).map((f) => [f.id, { x: f.x, y: f.y, w: f.w, h: f.h }]));
      const scopeIdSet = targetSet ?? new Set(workingLayer.nodes.map((n) => n.id));
      const nextScopedEdges = workingLayer.edges.filter(
        (e) => scopeIdSet.has(e.from) && scopeIdSet.has(e.to)
      );

      mutateBoard((prev) =>
        updateLayerAtPath(prev, startPath, (layer) => {
          for (const n of layer.nodes) {
            const nextN = nextNodesById.get(n.id);
            if (!nextN) continue;
            n.x = nextN.x;
            n.y = nextN.y;
          }
          const preservedExternalEdges = layer.edges.filter(
            (e) => !(scopeIdSet.has(e.from) && scopeIdSet.has(e.to))
          );
          layer.edges = [...preservedExternalEdges, ...nextScopedEdges];
          for (const f of layer.frames ?? []) {
            const r = frameMap.get(f.id);
            if (r) {
              f.x = r.x;
              f.y = r.y;
              f.w = r.w;
              f.h = r.h;
            }
          }
        })
      );

      if (isPartial && targetSet) {
        useWorkspaceUiStore.getState().showToast(t("toast.layoutPartialDone", { count: targetSet.size }), { undo: true });
        return;
      }

      const updatedBoard = boardRef.current;
      if (updatedBoard) {
        const chain = resolveLayerChain(updatedBoard, startPath);
        const nextLayer = chain[chain.length - 1]?.layer;
        if (nextLayer && nextLayer.nodes.length > 0) {
          const { w, h } = getLiveStageSize(stageRef);
          const insets = measureFitSafeInsets(stageRef.current, startPath.length > 0);
          const nextHidden = resolveNodeFoldState(nextLayer).hiddenNodeIds;
          const fitted = computeFitViewport(
            nextLayer.nodes,
            w,
            h,
            startPath.length > 0,
            nextLayer.frames ?? [],
            "readable",
            { measuredSizes: boxes, insets, hiddenNodeIds: nextHidden }
          );
          glideToViewport(fitted, 210);
        }
      }
      useWorkspaceUiStore.getState().showToast(t("toast.layoutDone"), { undo: true });
    },
    [
      boardRef,
      currentLayer,
      glideToViewport,
      measureCurrentLayerBoxes,
      mutateBoard,
      path,
      selectedIds,
      stageRef,
    ]
  );

  const handleAutoLayout = useCallback(() => {
    void runAutoLayout();
  }, [runAutoLayout]);
  const handleAutoLayoutBatch = useCallback(
    (ids: string[]) => {
      void runAutoLayout(ids);
    },
    [runAutoLayout]
  );

  return {
    measureCurrentLayerBoxes,
    handleFitView,
    handleResetZoom100,
    handleToggleMobileZoom,
    handleToggleSpotlight,
    exitSpotlight,
    handleAutoLayout,
    handleAutoLayoutBatch,
    ...kbNav,
  };
}
