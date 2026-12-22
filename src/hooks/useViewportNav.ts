import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Board, ViewportState } from "../../shared/types.js";
import {
  computeFitViewport,
  computeLayerContentBounds,
  estimateCardBox,
  isLayerContentOffscreen,
  MOBILE_VIEWPORT_MAX_W,
  resolveLayerChain,
  resolveNodeFoldState,
  type CardBoxSize,
} from "../domain/index.js";
import { useBoardStore } from "../store/useBoardStore.js";
import { getLiveStageSize, measureFitSafeInsets } from "./viewFitHelpers.js";
import {
  DEFAULT_VIEWPORT,
  persistLocalViewport,
  resolveInitialLayerViewport,
} from "./viewportStorage.js";

function measureStageCardBoxes(stageEl: HTMLDivElement | null): Map<string, CardBoxSize> {
  const sizes = new Map<string, CardBoxSize>();
  if (!stageEl) return sizes;
  stageEl.querySelectorAll<HTMLElement>("[data-node-id]").forEach((el) => {
    const id = el.dataset.nodeId;
    if (id && el.offsetWidth > 0 && el.offsetHeight > 0) {
      sizes.set(id, { w: el.offsetWidth, h: el.offsetHeight });
    }
  });
  return sizes;
}

function layerKeyOf(boardId: string, path: string[]): string {
  return `${boardId}:${path.length > 0 ? path.join("/") : "root"}`;
}

export function useViewportNav(
  boardRef: React.MutableRefObject<Board | null>,
  activeBoardId: string | null,
  stageRef: React.RefObject<HTMLDivElement | null>,
  triggerPop: (id: string) => void,
  onSelectNode: (nodeId: string) => void,
  rightInsetPxRef?: React.MutableRefObject<number>
) {
  const board = useBoardStore((s) => s.board);
  const [path, setPath] = useState<string[]>([]);
  const [viewport, setViewportState] = useState<ViewportState>(DEFAULT_VIEWPORT);

  const pathRef = useRef<string[]>(path);
  pathRef.current = path;
  const viewportRef = useRef<ViewportState>(viewport);
  const setViewport = useCallback(
    (next: ViewportState | ((prev: ViewportState) => ViewportState)) => {
      if (typeof next === "function") {
        setViewportState((prev) => {
          const resolved = next(prev);
          viewportRef.current = resolved;
          return resolved;
        });
      } else {
        viewportRef.current = next;
        setViewportState(next);
      }
    },
    []
  );
  const pendingFocusNodeIdRef = useRef<string | null>(null);
  const vpSaveTimerRef = useRef<number | null>(null);
  const activeBoardIdRef = useRef<string | null>(activeBoardId);
  activeBoardIdRef.current = activeBoardId;
  const autoFitPendingRef = useRef<{ key: string; board: Board } | null>(null);
  const userMovedCameraRef = useRef(false);
  const lastLayerKeyRef = useRef<string | null>(null);

  const persistSnapshot = useCallback(
    (boardId: string, targetPath: string[], vp: ViewportState) => {
      const curBoard = boardRef.current;
      const { w, h } = getLiveStageSize(stageRef);
      const measuredSizes = measureStageCardBoxes(stageRef.current);
      const layer =
        curBoard && curBoard.id === boardId
          ? resolveLayerChain(curBoard, targetPath)[targetPath.length]?.layer
          : undefined;
      const bounds = layer
        ? computeLayerContentBounds(
            layer.nodes,
            layer.frames ?? [],
            measuredSizes,
            resolveNodeFoldState(layer).hiddenNodeIds
          )
        : null;
      persistLocalViewport(boardId, targetPath, vp, { stageW: w, stageH: h, bounds });
    },
    [boardRef, stageRef]
  );

  const handleViewportChange = useCallback(
    (vp: ViewportState) => {
      userMovedCameraRef.current = true;
      autoFitPendingRef.current = null;
      setViewport(vp);
      const boardId = activeBoardIdRef.current;
      if (!boardId) return;
      const curPath = [...pathRef.current];
      if (vpSaveTimerRef.current) window.clearTimeout(vpSaveTimerRef.current);
      vpSaveTimerRef.current = window.setTimeout(() => {
        persistSnapshot(boardId, curPath, viewportRef.current);
      }, 180);
    },
    [persistSnapshot, setViewport]
  );

  const initViewportForLayer = useCallback(
    (targetBoard: Board, opts?: { path?: string[]; forceIfUnmoved?: boolean }) => {
      const targetPath = opts?.path ?? (opts?.forceIfUnmoved ? pathRef.current : []);
      const chain = resolveLayerChain(targetBoard, targetPath);
      const safePath = chain.length - 1 < targetPath.length ? targetPath.slice(0, chain.length - 1) : targetPath;
      const activeLayer = chain[chain.length - 1]?.layer;
      if (!activeLayer) return;

      const key = layerKeyOf(targetBoard.id, safePath);
      const stageEl = stageRef.current;
      const { w, h } = getLiveStageSize(stageRef);
      const measuredSizes = measureStageCardBoxes(stageEl);
      const hasDomBoxes = activeLayer.nodes.length === 0 || measuredSizes.size > 0;
      const insets = stageEl ? measureFitSafeInsets(stageEl, safePath.length > 0) : undefined;

      if (opts?.forceIfUnmoved && userMovedCameraRef.current) {
        const offscreen = isLayerContentOffscreen(
          activeLayer.nodes,
          activeLayer.frames ?? [],
          viewportRef.current,
          w,
          h,
          measuredSizes,
          16,
          resolveNodeFoldState(activeLayer).hiddenNodeIds
        );
        if (!offscreen) return;
      }

      const { viewport: initialVp, autoFitted } = resolveInitialLayerViewport({
        boardId: targetBoard.id,
        path: safePath,
        layer: activeLayer,
        stageW: w,
        stageH: h,
        hasMasthead: safePath.length > 0,
        measuredSizes: measuredSizes.size > 0 ? measuredSizes : undefined,
        insets,
      });

      lastLayerKeyRef.current = key;
      userMovedCameraRef.current = false;
      if (autoFitted) {
        autoFitPendingRef.current = stageEl && hasDomBoxes ? null : { key, board: targetBoard };
      } else {
        autoFitPendingRef.current = null;
      }
      setViewport(initialVp);
    },
    [setViewport, stageRef, viewportRef]
  );

  const pathKey = path.join("/");
  useEffect(() => {
    const curBoard = boardRef.current;
    if (!activeBoardId || !curBoard) return;
    const chain = resolveLayerChain(curBoard, path);
    const activeLayer = chain[chain.length - 1]?.layer;
    const pendingFocusId = pendingFocusNodeIdRef.current;
    if (pendingFocusId && activeLayer) {
      pendingFocusNodeIdRef.current = null;
      const targetNode = activeLayer.nodes.find((n) => n.id === pendingFocusId);
      if (targetNode) {
        const box = estimateCardBox(targetNode);
        const rightInset = rightInsetPxRef?.current ?? 0;
        const { w: stageW } = getLiveStageSize(stageRef);
        const offsetX = rightInset > 0 && stageW >= 900 ? Math.round(rightInset / 2) : 0;
        const focusedVp: ViewportState = {
          scale: 1,
          x: Math.round(-(targetNode.x + box.w / 2) - offsetX),
          y: Math.round(-(targetNode.y + box.h / 2)),
        };
        lastLayerKeyRef.current = layerKeyOf(curBoard.id, path);
        userMovedCameraRef.current = true;
        autoFitPendingRef.current = null;
        setViewport(focusedVp);
        persistSnapshot(curBoard.id, path, focusedVp);
        onSelectNode(targetNode.id);
        triggerPop(targetNode.id);
        return;
      }
    }
    const key = layerKeyOf(curBoard.id, path);
    if (lastLayerKeyRef.current === key) return;
    initViewportForLayer(curBoard, { path });
  }, [activeBoardId, boardRef, initViewportForLayer, onSelectNode, path, persistSnapshot, rightInsetPxRef, setViewport, stageRef, triggerPop]);

  useLayoutEffect(() => {
    const pending = autoFitPendingRef.current;
    if (!pending || !board || !activeBoardId || board.id !== activeBoardId) return;
    const key = layerKeyOf(board.id, path);
    if (pending.key !== key) return;
    if (pending.board !== board) {
      autoFitPendingRef.current = null;
      return;
    }

    const tryApplyMeasuredFit = (): boolean => {
      const curPending = autoFitPendingRef.current;
      if (!curPending || curPending.key !== key || curPending.board !== board || userMovedCameraRef.current) {
        return true;
      }
      const stageEl = stageRef.current;
      if (!stageEl) return false;
      const stageRect = stageEl.getBoundingClientRect();
      if (stageRect.width <= 0 || stageRect.height <= 0) return false;

      const chain = resolveLayerChain(board, path);
      const activeLayer = chain[chain.length - 1]?.layer;
      if (!activeLayer) {
        autoFitPendingRef.current = null;
        return true;
      }
      const measuredSizes = measureStageCardBoxes(stageEl);
      if (activeLayer.nodes.length > 0 && measuredSizes.size === 0) return false;

      const insets = measureFitSafeInsets(stageEl, path.length > 0);
      const mode = stageRect.width <= MOBILE_VIEWPORT_MAX_W ? "readable" : "fit";
      const fitted = computeFitViewport(
        activeLayer.nodes,
        stageRect.width,
        stageRect.height,
        path.length > 0,
        activeLayer.frames ?? [],
        mode,
        { measuredSizes, insets, hiddenNodeIds: resolveNodeFoldState(activeLayer).hiddenNodeIds }
      );
      autoFitPendingRef.current = null;
      const cur = viewportRef.current;
      if (Math.hypot(cur.x - fitted.x, cur.y - fitted.y) > 1 || Math.abs(cur.scale - fitted.scale) > 0.002) {
        setViewport(fitted);
      }
      return true;
    };

    if (tryApplyMeasuredFit()) return;
    let rafId = 0;
    let remaining = 45;
    const tick = () => {
      rafId = 0;
      if (tryApplyMeasuredFit() || --remaining <= 0) {
        if (autoFitPendingRef.current?.board === board) autoFitPendingRef.current = null;
        return;
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [activeBoardId, board, path, pathKey, setViewport, stageRef, viewportRef]);

  return {
    path,
    setPath,
    pathRef,
    viewport,
    setViewport,
    viewportRef,
    pendingFocusNodeIdRef,
    initViewportForLayer,
    handleViewportChange,
  };
}
