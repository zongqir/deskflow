import { useCallback, useEffect, useRef } from "react";
import type { Board, CanvasLayer, ViewportState } from "../../shared/types.js";
import { t } from "../../shared/i18n/index.js";
import {
  computeEnsureNodeVisibleViewport,
  extendSelectionWithStack,
  findNextNodeInDirection,
  pickInitialLinkTarget,
  stepLinkTarget,
  type CardBoxSize,
  type NavDirection,
  type NodeRect,
  type SmoothPanToFn,
} from "../domain/index.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import type { ToastOptions } from "./useSessionSync.js";
import { getLiveStageSize, measureSafeViewportInsets } from "./viewFitHelpers.js";

export interface UseKbNavigationActionsParams {
  boardRef: React.MutableRefObject<Board | null>;
  stageRef: React.RefObject<HTMLDivElement | null>;
  smoothPanToRef: React.MutableRefObject<SmoothPanToFn | null>;
  path: string[];
  currentLayer: CanvasLayer;
  viewportRef: React.MutableRefObject<ViewportState>;
  selectedIds: Set<string>;
  focusOnly: boolean;
  spotlightChain: { nodeIds: Set<string>; edgeIds: Set<string> } | null;
  measureCurrentLayerBoxes: () => Map<string, CardBoxSize>;
  setSelectedIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  onViewportChange: (vp: ViewportState) => void;
  showToast: (text: string, opts?: ToastOptions) => void;
}

export function useKbNavigationActions({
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
  setSelectedIds,
  onViewportChange,
  showToast,
}: UseKbNavigationActionsParams) {
  const navMemoryRef = useRef<Map<string, string>>(new Map());
  const extNavStackRef = useRef<string[]>([]);
  const pathKey = path.join("/");
  const activeBoardId = boardRef.current?.id ?? null;

  useEffect(() => {
    navMemoryRef.current.clear();
    extNavStackRef.current = [];
  }, [activeBoardId, pathKey]);

  const ensureRectVisible = useCallback(
    (targetRect: NodeRect, w: number, h: number) => {
      const insets = measureSafeViewportInsets(stageRef.current);
      const nextVp = computeEnsureNodeVisibleViewport(viewportRef.current, targetRect, w, h, insets);
      if (!nextVp) return;
      if (smoothPanToRef.current) {
        smoothPanToRef.current(nextVp, 190);
      } else {
        onViewportChange(nextVp);
      }
    },
    [onViewportChange, smoothPanToRef, stageRef, viewportRef]
  );

  const navOpts = useCallback(
    () => {
      const { w, h } = getLiveStageSize(stageRef);
      return {
        w,
        h,
        opts: {
          measuredSizes: measureCurrentLayerBoxes(),
          focusOnly,
          spotlightChain,
          viewport: viewportRef.current,
          stageWidth: w,
          stageHeight: h,
          childMemory: navMemoryRef.current,
        },
      };
    },
    [focusOnly, measureCurrentLayerBoxes, spotlightChain, stageRef, viewportRef]
  );

  const handleNavigateDirection = useCallback(
    (direction: NavDirection) => {
      if (currentLayer.nodes.length === 0) return;
      const { w, h, opts } = navOpts();
      const res = findNextNodeInDirection(currentLayer, selectedIds, direction, opts);
      if (!res) return;
      if (res.rememberChild) {
        navMemoryRef.current.set(res.rememberChild.key, res.rememberChild.childId);
      }
      extNavStackRef.current = [res.targetId];
      setSelectedIds(new Set([res.targetId]));
      ensureRectVisible(res.targetRect, w, h);
    },
    [currentLayer, ensureRectVisible, navOpts, selectedIds, setSelectedIds]
  );

  const handleExtendDirection = useCallback(
    (direction: NavDirection) => {
      if (currentLayer.nodes.length === 0) return;
      const { w, h, opts } = navOpts();
      const res = extendSelectionWithStack(
        currentLayer,
        selectedIds,
        extNavStackRef.current,
        direction,
        opts
      );
      if (!res) return;
      if (res.rememberChild) {
        navMemoryRef.current.set(res.rememberChild.key, res.rememberChild.childId);
      }
      extNavStackRef.current = res.nextStack;
      setSelectedIds(res.nextSelectedIds);
      ensureRectVisible(res.targetRect, w, h);
    },
    [currentLayer, ensureRectVisible, navOpts, selectedIds, setSelectedIds]
  );

  const handleStartKbLink = useCallback(
    (sourceId: string) => {
      const { w, h, opts } = navOpts();
      const res = pickInitialLinkTarget(currentLayer, sourceId, opts);
      if (!res) {
        showToast(t("toast.linkNeedsTwo"));
        return;
      }
      useUiTransientStore.getState().setKbLink(sourceId, res.targetId);
      ensureRectVisible(res.targetRect, w, h);
    },
    [currentLayer, ensureRectVisible, navOpts, showToast]
  );

  const handleStepKbLink = useCallback(
    (direction: NavDirection) => {
      const ui = useUiTransientStore.getState();
      if (!ui.kbLinkSourceId) return;
      const { w, h, opts } = navOpts();
      const curTarget = ui.kbLinkTargetId ?? ui.kbLinkSourceId;
      const res = stepLinkTarget(currentLayer, ui.kbLinkSourceId, curTarget, direction, opts);
      if (!res) return;
      ui.setKbLink(ui.kbLinkSourceId, res.targetId);
      ensureRectVisible(res.targetRect, w, h);
    },
    [currentLayer, ensureRectVisible, navOpts]
  );

  return {
    handleNavigateDirection,
    handleExtendDirection,
    handleStartKbLink,
    handleStepKbLink,
  };
}
