import { useCallback } from "react";
import type { Board, CardShape, FrameTint, PortSide, StageFrame, ViewportState } from "../../shared/types.js";
import { t } from "../../shared/i18n/index.js";
import { createId } from "../utils/id.js";
import { useUiTransientStore } from "../store/useUiTransientStore.js";
import { useWorkspaceUiStore } from "../store/useWorkspaceUiStore.js";
import {
  applyFrameRenameGeometry,
  canNodeFoldBranch,
  computeEnsureNodeVisibleViewport,
  createEmptyStageFrameInLayer,
  groupSelectedIntoStageFrame,
  pruneStaleNodeCollapsed,
  refitStageFrames,
  resolveNodeFoldState,
  sanitizeLayerOwnership,
  screenToWorld,
  syncFrameMembershipForRect,
  syncNestedChildFramesForResizedParent,
  syncNestedFrameParentForRect,
  unfoldFrameAndSeparate,
  unfoldNodeAndSeparate,
  updateLayerAtPath,
  type CardBoxSize,
  type FrameRect,
  type GroupIntoStageFrameResult,
  type Point,
  type SmoothPanToFn,
} from "../domain/index.js";
import { getLiveStageSize, measureSafeViewportInsets } from "./viewFitHelpers.js";

export interface UseFlowActionsParams {
  path: string[];
  stageRef?: React.RefObject<HTMLDivElement | null>;
  viewportRef?: React.MutableRefObject<ViewportState>;
  smoothPanToRef?: React.MutableRefObject<SmoothPanToFn | null>;
  onViewportChange?: (vp: ViewportState) => void;
  selectedIds: Set<string>;
  measureCurrentLayerBoxes: () => Map<string, CardBoxSize>;
  mutateBoard: (updater: (draft: Board) => Board) => void;
}

export function useFlowActions({
  path,
  stageRef,
  viewportRef,
  smoothPanToRef,
  onViewportChange,
  selectedIds,
  measureCurrentLayerBoxes,
  mutateBoard,
}: UseFlowActionsParams) {
  const handleToggleEdge = useCallback(
    (fromId: string, toId: string, fromSide?: PortSide, toSide?: PortSide) => {
      const boxes = measureCurrentLayerBoxes();
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const exact = layer.edges.find((e) =>
            fromSide === undefined && toSide === undefined
              ? e.from === fromId && e.to === toId
              : e.from === fromId &&
                e.to === toId &&
                e.fromSide === fromSide &&
                e.toSide === toSide
          );
          if (exact) {
            layer.edges = layer.edges.filter((e) => e.id !== exact.id);
            pruneStaleNodeCollapsed(layer);
          } else {
            const fromNode = layer.nodes.find((n) => n.id === fromId);
            if (fromNode?.collapsed) unfoldNodeAndSeparate(layer, fromId, boxes);
            layer.edges.push({ id: createId("e"), from: fromId, to: toId, fromSide, toSide });
          }
        })
      );
    },
    [measureCurrentLayerBoxes, mutateBoard, path]
  );

  const handleBendEdge = useCallback(
    (edgeId: string, bend: { x: number; y: number } | undefined) => {
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const edge = layer.edges.find((e) => e.id === edgeId);
          if (edge) edge.bend = bend;
        })
      );
    },
    [mutateBoard, path]
  );

  const handleResetEdgeBend = useCallback(
    (edgeId: string) => handleBendEdge(edgeId, undefined),
    [handleBendEdge]
  );

  const handleUpdateEdgeLabel = useCallback(
    (edgeId: string, label: string) => {
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const edge = layer.edges.find((e) => e.id === edgeId);
          if (edge) edge.label = label || undefined;
        })
      );
    },
    [mutateBoard, path]
  );

  const handleDeleteEdge = useCallback(
    (edgeId: string) => {
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          layer.edges = layer.edges.filter((e) => e.id !== edgeId);
          pruneStaleNodeCollapsed(layer);
        })
      );
    },
    [mutateBoard, path]
  );

  const handleToggleEdgeRouting = useCallback(
    (edgeId: string) => {
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const edge = layer.edges.find((e) => e.id === edgeId);
          if (edge) edge.routing = edge.routing === "ortho" ? "curve" : "ortho";
        })
      );
    },
    [mutateBoard, path]
  );

  const handleToggleEdgeDashed = useCallback(
    (edgeId: string) => {
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const edge = layer.edges.find((e) => e.id === edgeId);
          if (edge) {
            edge.dashed = !edge.dashed;
            pruneStaleNodeCollapsed(layer);
          }
        })
      );
    },
    [mutateBoard, path]
  );

  const handleSetShape = useCallback(
    (nodeId: string, shape: CardShape) => {
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const n = layer.nodes.find((x) => x.id === nodeId);
          if (!n || (n.shape ?? "rect") === shape) return;
          n.shape = shape;
        })
      );
    },
    [mutateBoard, path]
  );

  const handleCycleShape = useCallback(
    (nodeId: string) => {
      const order: CardShape[] = ["rect", "pill", "decision"];
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const n = layer.nodes.find((x) => x.id === nodeId);
          if (!n) return;
          const cur = n.shape ?? "rect";
          n.shape = order[(order.indexOf(cur) + 1) % order.length];
        })
      );
    },
    [mutateBoard, path]
  );

  const handleCycleShapeBatch = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const order: CardShape[] = ["rect", "pill", "decision"];
      const idSet = new Set(ids);
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const targets = layer.nodes.filter((x) => idSet.has(x.id));
          if (targets.length === 0) return;
          const firstCur = targets[0].shape ?? "rect";
          const nextShape = order[(order.indexOf(firstCur) + 1) % order.length];
          targets.forEach((n) => {
            n.shape = nextShape;
          });
        })
      );
    },
    [mutateBoard, path]
  );

  const handleGroupSelectedIntoFrame = useCallback(
    (tint?: FrameTint) => {
      const selectedFrameIds = useWorkspaceUiStore.getState().selectedFrameIds;
      if (selectedIds.size + selectedFrameIds.size < 1) return;
      const newId = createId("f");
      const boxes = measureCurrentLayerBoxes();
      const outcome: { current: GroupIntoStageFrameResult } = {
        current: { ok: false, reason: "too-few" },
      };
      mutateBoard((prev) => {
        const next = updateLayerAtPath(prev, path, (layer) => {
          outcome.current = groupSelectedIntoStageFrame(layer, selectedIds, {
            newFrameId: newId,
            selectedFrameIds,
            tint,
            measuredSizes: boxes,
          });
        });
        return outcome.current.ok ? next : prev;
      });
      if (outcome.current.ok) {
        useWorkspaceUiStore.getState().clearSelection();
        useUiTransientStore.getState().requestRenameFrame(outcome.current.frameId);
      } else if (outcome.current.reason === "max-depth") {
        useWorkspaceUiStore.getState().showToast(t("toast.frameMaxDepth"));
      }
    },
    [measureCurrentLayerBoxes, mutateBoard, path, selectedIds]
  );

  const handleCreateEmptyFrame = useCallback(
    (preferredCenter?: Point, tint?: FrameTint) => {
      const newId = createId("f");
      const boxes = measureCurrentLayerBoxes();
      const { w: sw, h: sh } = stageRef ? getLiveStageSize(stageRef) : { w: 1200, h: 760 };
      const vp = viewportRef?.current ?? { x: 0, y: 0, scale: 1 };
      const center = preferredCenter ?? screenToWorld(sw / 2, sh / 2, vp, sw, sh);
      let created: StageFrame | null = null;
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          created = createEmptyStageFrameInLayer(layer, {
            newFrameId: newId,
            preferredCenter: center,
            tint,
            measuredSizes: boxes,
          });
        })
      );
      useWorkspaceUiStore.getState().clearSelection();
      useUiTransientStore.getState().requestRenameFrame(newId);
      if (created && stageRef?.current && viewportRef) {
        const f = created as StageFrame;
        const insets = measureSafeViewportInsets(stageRef.current);
        const nextVp = computeEnsureNodeVisibleViewport(
          viewportRef.current,
          { left: f.x, top: f.y, right: f.x + f.w, bottom: f.y + f.h, w: f.w, h: f.h, cx: f.x + f.w / 2, cy: f.y + f.h / 2 },
          sw,
          sh,
          insets
        );
        if (nextVp) {
          if (smoothPanToRef?.current) smoothPanToRef.current(nextVp, 190);
          else onViewportChange?.(nextVp);
        }
      }
    },
    [measureCurrentLayerBoxes, mutateBoard, onViewportChange, path, smoothPanToRef, stageRef, viewportRef]
  );

  const handleSetFrameTint = useCallback(
    (frameId: string, tint: FrameTint) => {
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const f = (layer.frames ?? []).find((item) => item.id === frameId);
          if (f) f.tint = tint === "none" ? undefined : tint;
        })
      );
    },
    [mutateBoard, path]
  );

  const handleMoveFrame = useCallback(
    (
      frameId: string,
      rect: FrameRect,
      carriedNodes: Map<string, Point>,
      carriedFrames?: Map<string, Point>
    ) => {
      const boxes = measureCurrentLayerBoxes();
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          layer.nodes.forEach((n) => {
            const p = carriedNodes.get(n.id);
            if (p) {
              n.x = p.x;
              n.y = p.y;
            }
          });
          if (carriedFrames && carriedFrames.size > 0) {
            for (const f of layer.frames ?? []) {
              const fp = carriedFrames.get(f.id);
              if (fp) {
                f.x = fp.x;
                f.y = fp.y;
              }
            }
          }
          const moved = (layer.frames ?? []).find((f) => f.id === frameId);
          if (moved?.collapsed) {
            moved.x = Math.round(rect.x);
            moved.y = Math.round(rect.y);
            syncNestedFrameParentForRect(layer, frameId, rect, boxes);
          } else {
            syncFrameMembershipForRect(layer, frameId, rect, boxes);
            syncNestedFrameParentForRect(layer, frameId, rect, boxes);
          }
          pruneStaleNodeCollapsed(layer);
        })
      );
    },
    [measureCurrentLayerBoxes, mutateBoard, path]
  );

  const handleResizeFrame = useCallback(
    (frameId: string, rect: FrameRect) => {
      const boxes = measureCurrentLayerBoxes();
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          syncNestedChildFramesForResizedParent(layer, frameId, rect, boxes);
          syncFrameMembershipForRect(layer, frameId, rect, boxes);
          pruneStaleNodeCollapsed(layer);
        })
      );
    },
    [measureCurrentLayerBoxes, mutateBoard, path]
  );

  const handleFitFrameToContent = useCallback(
    (frameId: string) => {
      const boxes = measureCurrentLayerBoxes();
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          refitStageFrames(layer, boxes, new Set([frameId]));
        })
      );
    },
    [measureCurrentLayerBoxes, mutateBoard, path]
  );

  const handleRenameFrame = useCallback(
    (frameId: string, title: string) => {
      const boxes = measureCurrentLayerBoxes();
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          applyFrameRenameGeometry(layer, frameId, title, boxes);
        })
      );
    },
    [measureCurrentLayerBoxes, mutateBoard, path]
  );

  const handleToggleFramePinned = useCallback(
    (frameId: string) => {
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const f = (layer.frames ?? []).find((item) => item.id === frameId);
          if (!f) return;
          if (f.pinned) delete f.pinned;
          else f.pinned = true;
        })
      );
    },
    [mutateBoard, path]
  );

  const handleToggleFrameCollapsed = useCallback(
    (frameId: string) => {
      const boxes = measureCurrentLayerBoxes();
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const f = (layer.frames ?? []).find((item) => item.id === frameId);
          if (!f) return;
          if (f.collapsed) {
            unfoldFrameAndSeparate(layer, frameId, boxes);
          } else {
            f.collapsed = true;
          }
        })
      );
    },
    [measureCurrentLayerBoxes, mutateBoard, path]
  );

  const handleToggleNodeCollapsed = useCallback(
    (nodeId: string) => {
      const boxes = measureCurrentLayerBoxes();
      let foldedIds: ReadonlySet<string> | null = null;
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const n = layer.nodes.find((item) => item.id === nodeId);
          if (!n) return;
          if (n.collapsed) {
            unfoldNodeAndSeparate(layer, nodeId, boxes);
          } else if (canNodeFoldBranch(layer, nodeId)) {
            n.collapsed = true;
            foldedIds = resolveNodeFoldState(layer).hiddenNodeIds;
          }
        })
      );
      if (foldedIds && (foldedIds as Set<string>).size > 0) {
        const hidden = foldedIds as ReadonlySet<string>;
        const ui = useWorkspaceUiStore.getState();
        ui.setSelectedIds((prev) => {
          const next = new Set(Array.from(prev).filter((id) => !hidden.has(id)));
          return next.size === prev.size ? prev : next;
        });
        if (ui.spotlightNodeId && hidden.has(ui.spotlightNodeId)) {
          ui.setSpotlightNodeId(null);
        }
      }
    },
    [measureCurrentLayerBoxes, mutateBoard, path]
  );

  const handleDeleteFrame = useCallback(
    (frameId: string) => {
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          if (layer.frames) {
            layer.frames = layer.frames.filter((f) => f.id !== frameId);
          }
          sanitizeLayerOwnership(layer);
          pruneStaleNodeCollapsed(layer);
        })
      );
      const cur = useWorkspaceUiStore.getState().selectedFrameIds;
      if (cur.has(frameId)) {
        const next = new Set(cur);
        next.delete(frameId);
        useWorkspaceUiStore.getState().setSelectedFrameIds(next);
      }
      useWorkspaceUiStore.getState().showToast(t("toast.frameRemoved"));
    },
    [mutateBoard, path]
  );

  const handleDeleteFramesBatch = useCallback(
    (frameIds: string[]) => {
      if (frameIds.length === 0) return;
      const delSet = new Set(frameIds);
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          if (layer.frames) {
            layer.frames = layer.frames.filter((f) => !delSet.has(f.id));
          }
          sanitizeLayerOwnership(layer);
          pruneStaleNodeCollapsed(layer);
        })
      );
      useWorkspaceUiStore.getState().clearSelectedFrameIds();
    },
    [mutateBoard, path]
  );

  return {
    handleToggleEdge, handleBendEdge, handleResetEdgeBend, handleUpdateEdgeLabel,
    handleDeleteEdge, handleToggleEdgeRouting, handleToggleEdgeDashed,
    handleSetShape, handleCycleShape, handleCycleShapeBatch,
    handleGroupSelectedIntoFrame, handleCreateEmptyFrame, handleSetFrameTint,
    handleToggleFramePinned, handleToggleFrameCollapsed, handleToggleNodeCollapsed,
    handleMoveFrame, handleResizeFrame, handleFitFrameToContent, handleRenameFrame,
    handleDeleteFrame, handleDeleteFramesBatch,
  };
}
