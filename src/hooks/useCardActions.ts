import { useCallback, useRef } from "react";
import type { Board, CardNode, PortSide, ViewportState } from "../../shared/types.js";
import { extractTitleFromHtml, htmlToPlainText } from "../../shared/markdown.js";
import { t } from "../../shared/i18n/index.js";
import { escapeHtmlText, replaceCardHeadlineHtml } from "../../shared/sanitize.js";
import { extractDeadlineFromText } from "../../shared/deadline.js";
import { sanitizeHtmlSync } from "../editor/sanitizeBridge.js";
import { createId } from "../utils/id.js";
import {
  appendBalancedChild,
  captureRootSnapshot,
  countDescendantCards,
  deleteNodesPreservingTrees,
  depositNodeIntoCollapsedFrame,
  diffRootShifts,
  EMPTY_EDIT_CARD_BOX,
  expandStageFramesAndSeparate,
  expandStageFramesToFit,
  findFrameContainingPoint,
  getStageFramePadTop,
  materializeImplicitFrameIds,
  placeQuickAddCardInLayer,
  resolveCardBox,
  resolveGrowthCollisions,
  resolveLayerChain,
  resolveLayerGeometry,
  revertExternalCollisionShifts,
  spawnChildAtPort,
  spawnStackedCardBelowInLayer,
  STAGE_FRAME_PAD_X,
  updateLayerAtPath,
  type BranchSide,
  type CardBoxSize,
  type ExternalCollisionShifts,
  type Point,
} from "../domain/index.js";
import type { ToastOptions } from "./useSessionSync.js";

export interface UseCardActionsParams {
  boardRef: React.MutableRefObject<Board | null>;
  preSpotlightVpRef: React.MutableRefObject<ViewportState | null>;
  path: string[];
  spotlightNodeId: string | null;
  measureCurrentLayerBoxes: () => Map<string, CardBoxSize>;
  setSelectedIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  setEditingId: React.Dispatch<React.SetStateAction<string | null>>;
  setEditOverrideText: React.Dispatch<React.SetStateAction<string | null>>;
  setNewEditingId: React.Dispatch<React.SetStateAction<string | null>>;
  setSpotlightNodeId: React.Dispatch<React.SetStateAction<string | null>>;
  mutateBoard: (updater: (draft: Board) => Board) => void;
  showToast: (text: string, opts?: ToastOptions) => void;
}

export function useCardActions({
  boardRef,
  preSpotlightVpRef,
  path,
  spotlightNodeId,
  measureCurrentLayerBoxes,
  setSelectedIds,
  setEditingId,
  setEditOverrideText,
  setNewEditingId,
  setSpotlightNodeId,
  mutateBoard,
  showToast,
}: UseCardActionsParams) {
  const pendingNewIdsRef = useRef<Set<string>>(new Set());
  const pendingSpawnShiftsRef = useRef<Map<string, ExternalCollisionShifts>>(new Map());
  const runTrackedSpawn = useCallback((newId: string, layer: Board["root"], fn: () => void) => {
    const snap = captureRootSnapshot(layer);
    fn();
    const spawned = layer.nodes.find((n) => n.id === newId);
    if (spawned && !spawned.createdAt) spawned.createdAt = new Date().toISOString();
    const shifts = diffRootShifts(snap, layer, newId);
    if (shifts.nodes.size > 0 || shifts.frames.size > 0) pendingSpawnShiftsRef.current.set(newId, shifts);
  }, []);

  const pruneEmptyNewNode = useCallback(
    (nodeId: string) => {
      const boxes = measureCurrentLayerBoxes();
      const recordedShifts = pendingSpawnShiftsRef.current.get(nodeId);
      pendingSpawnShiftsRef.current.delete(nodeId);
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const target = layer.nodes.find((n) => n.id === nodeId);
          if (!target || (target.children?.nodes?.length ?? 0) > 0) return;
          deleteNodesPreservingTrees(layer, new Set([nodeId]), boxes);
          if (recordedShifts) {
            revertExternalCollisionShifts(layer, recordedShifts);
            expandStageFramesToFit(layer, boxes);
          }
        })
      );
      setSelectedIds((prev) => {
        if (!prev.has(nodeId)) return prev;
        const next = new Set(prev);
        next.delete(nodeId);
        return next;
      });
    },
    [measureCurrentLayerBoxes, mutateBoard, path, setSelectedIds]
  );

  const beginNewCardEdit = useCallback(
    (id: string) => {
      setSelectedIds(new Set([id]));
      setEditOverrideText(null);
      setEditingId(id);
      setNewEditingId(id);
    },
    [setEditOverrideText, setEditingId, setNewEditingId, setSelectedIds]
  );

  const createCardAt = useCallback(
    (wx: number, wy: number, linkFromIds?: string[]) => {
      const newId = createId("n");
      const boxes = measureCurrentLayerBoxes();
      pendingNewIdsRef.current.add(newId);
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const resolved = (layer.frames?.length ?? 0) > 0 ? resolveLayerGeometry(layer, boxes) : null;
          if (resolved) materializeImplicitFrameIds(layer, boxes);
          const hitFrameId = resolved
            ? findFrameContainingPoint(
                { x: wx + EMPTY_EDIT_CARD_BOX.w / 2, y: wy + EMPTY_EDIT_CARD_BOX.h / 2 },
                layer,
                resolved.frameRects
              )
            : null;
          let cardX = wx;
          let cardY = wy;
          if (hitFrameId && resolved) {
            const hitFrame = (layer.frames ?? []).find((f) => f.id === hitFrameId);
            const hitRect = resolved.frameRects.get(hitFrameId);
            if (hitFrame && hitRect) {
              cardX = Math.max(wx, Math.round(hitRect.x + STAGE_FRAME_PAD_X));
              cardY = Math.max(wy, Math.round(hitRect.y + getStageFramePadTop(hitFrame)));
            }
          }
          layer.nodes.push({
            id: newId,
            html: "<p></p>",
            title: "",
            x: cardX,
            y: cardY,
            ...(hitFrameId ? { frameId: hitFrameId } : {}),
            weight: 0,
            flow: "none",
            done: false,
            createdAt: new Date().toISOString(),
            children: { nodes: [], edges: [] },
          });
          if (linkFromIds && linkFromIds.length > 0) {
            for (const fromId of linkFromIds) {
              layer.edges.push({ id: createId("e"), from: fromId, to: newId });
            }
          }
          if (hitFrameId) {
            expandStageFramesAndSeparate(layer, boxes, new Set([hitFrameId]));
          }
        })
      );
      beginNewCardEdit(newId);
    },
    [beginNewCardEdit, measureCurrentLayerBoxes, mutateBoard, path]
  );

  const spawnCardBelow = useCallback(
    (anchorId: string, linkFromIds?: string[]) => {
      const newId = createId("n");
      pendingNewIdsRef.current.add(newId);
      const boxes = measureCurrentLayerBoxes();
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          runTrackedSpawn(newId, layer, () => {
            spawnStackedCardBelowInLayer(layer, anchorId, newId, boxes, linkFromIds);
          });
        })
      );
      beginNewCardEdit(newId);
    },
    [beginNewCardEdit, measureCurrentLayerBoxes, mutateBoard, path, runTrackedSpawn]
  );

  const handleQuickAddCard = useCallback(
    (text: string, parentId?: string) => {
      const clean = text.trim();
      if (!clean) return;
      const escaped = escapeHtmlText(clean);
      const detectedDue = extractDeadlineFromText(clean);
      const title = clean.length > 48 ? clean.slice(0, 48) + "…" : clean;
      const newId = createId("n");
      let attachedParentTitle: string | null = null;
      const boxes = measureCurrentLayerBoxes();
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const parent = parentId ? layer.nodes.find((n) => n.id === parentId) : undefined;
          if (parent) {
            const child = appendBalancedChild(layer, parent, newId, undefined, boxes);
            child.html = `<p>${escaped}</p>`;
            child.title = title;
            child.createdAt = new Date().toISOString();
            if (detectedDue) child.deadline = detectedDue;
            resolveGrowthCollisions(layer, child.id, (n) => resolveCardBox(n, boxes));
            attachedParentTitle = parent.title || t("common.thisBranch");
            return;
          }
          placeQuickAddCardInLayer(
            layer,
            {
              id: newId,
              html: `<p>${escaped}</p>`,
              title,
              deadline: detectedDue ?? undefined,
              createdAt: new Date().toISOString(),
            },
            boxes
          );
        })
      );
      if (attachedParentTitle) {
        showToast(detectedDue ? t("toast.addedUnderDue", { parent: attachedParentTitle, due: detectedDue }) : t("toast.addedUnder", { parent: attachedParentTitle }));
      } else {
        showToast(detectedDue ? t("toast.capturedDue", { due: detectedDue }) : t("toast.captured"));
      }
    },
    [measureCurrentLayerBoxes, mutateBoard, path, showToast]
  );

  const handleCommitEdit = useCallback(
    (nodeId: string, nextHtml: string) => {
      const cleanedHtml = sanitizeHtmlSync(nextHtml);
      const plain = htmlToPlainText(cleanedHtml).trim();
      const wasNew = pendingNewIdsRef.current.delete(nodeId);
      setEditingId(null);
      setEditOverrideText(null);
      setNewEditingId(null);

      if (wasNew && !plain) {
        pruneEmptyNewNode(nodeId);
        return;
      }
      pendingSpawnShiftsRef.current.delete(nodeId);

      const finalHtml = plain ? cleanedHtml : "<p></p>";
      const finalTitle = plain ? extractTitleFromHtml(cleanedHtml) : "";
      const detectedDue = plain ? extractDeadlineFromText(plain) : null;

      const curBoard = boardRef.current;
      if (curBoard) {
        const chain = resolveLayerChain(curBoard, path);
        const curNode = chain[chain.length - 1]?.layer.nodes.find((n) => n.id === nodeId);
        if (
          curNode &&
          curNode.html === finalHtml &&
          curNode.title === finalTitle &&
          (!detectedDue || Boolean(curNode.deadline))
        ) {
          return;
        }
      }

      const boxes = measureCurrentLayerBoxes();
      boxes.delete(nodeId);
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const target = layer.nodes.find((n) => n.id === nodeId);
          if (!target) return;
          target.html = finalHtml;
          target.title = finalTitle;
          if (detectedDue && !target.deadline) target.deadline = detectedDue;
          resolveGrowthCollisions(layer, target.id, (n) => resolveCardBox(n, boxes));
        })
      );
    },
    [boardRef, measureCurrentLayerBoxes, mutateBoard, path, pruneEmptyNewNode, setEditOverrideText, setEditingId, setNewEditingId]
  );

  const handleCancelEdit = useCallback(
    (nodeId: string) => {
      const wasNew = pendingNewIdsRef.current.delete(nodeId);
      setEditingId(null);
      setEditOverrideText(null);
      setNewEditingId(null);
      if (wasNew) {
        const curBoard = boardRef.current;
        const curNode = curBoard
          ? resolveLayerChain(curBoard, path).at(-1)?.layer.nodes.find((n) => n.id === nodeId)
          : undefined;
        if (curNode && !htmlToPlainText(curNode.html).trim() && (curNode.children?.nodes?.length ?? 0) === 0) {
          pruneEmptyNewNode(nodeId);
        }
      }
    },
    [boardRef, path, pruneEmptyNewNode, setEditOverrideText, setEditingId, setNewEditingId]
  );

  const spawnBranchFrom = useCallback(
    (fromNode: CardNode, side?: BranchSide) => {
      const newChildId = createId("n");
      pendingNewIdsRef.current.add(newChildId);
      const boxes = measureCurrentLayerBoxes();
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const parent = layer.nodes.find((n) => n.id === fromNode.id);
          if (parent) runTrackedSpawn(newChildId, layer, () => appendBalancedChild(layer, parent, newChildId, undefined, boxes, side));
        })
      );
      beginNewCardEdit(newChildId);
    },
    [beginNewCardEdit, measureCurrentLayerBoxes, mutateBoard, path, runTrackedSpawn]
  );

  const spawnFromPort = useCallback(
    (fromNode: CardNode, side: PortSide, dropWorld?: Point) => {
      const newChildId = createId("n");
      pendingNewIdsRef.current.add(newChildId);
      const boxes = measureCurrentLayerBoxes();
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const parent = layer.nodes.find((n) => n.id === fromNode.id);
          if (parent) runTrackedSpawn(newChildId, layer, () => spawnChildAtPort(layer, parent, newChildId, side, dropWorld, boxes));
        })
      );
      beginNewCardEdit(newChildId);
    },
    [beginNewCardEdit, measureCurrentLayerBoxes, mutateBoard, path, runTrackedSpawn]
  );

  const spawnSiblingAfter = useCallback(
    (parentId: string, afterSiblingId: string) => {
      const newSibId = createId("n");
      pendingNewIdsRef.current.add(newSibId);
      const boxes = measureCurrentLayerBoxes();
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const parent = layer.nodes.find((n) => n.id === parentId);
          if (parent) runTrackedSpawn(newSibId, layer, () => appendBalancedChild(layer, parent, newSibId, afterSiblingId, boxes));
        })
      );
      beginNewCardEdit(newSibId);
    },
    [beginNewCardEdit, measureCurrentLayerBoxes, mutateBoard, path, runTrackedSpawn]
  );

  const handleTabBranch = useCallback(
    (nodeId: string, nextHtml: string, side?: BranchSide) => {
      const cleanedHtml = sanitizeHtmlSync(nextHtml);
      const plain = htmlToPlainText(cleanedHtml).trim();
      const detectedDue = plain ? extractDeadlineFromText(plain) : null;
      const newChildId = createId("n");
      pendingNewIdsRef.current.add(newChildId);
      const boxes = measureCurrentLayerBoxes();
      boxes.delete(nodeId);
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const parent = layer.nodes.find((n) => n.id === nodeId);
          if (!parent) return;
          parent.html = plain ? cleanedHtml : "<p></p>";
          parent.title = plain ? extractTitleFromHtml(cleanedHtml) : "";
          if (detectedDue && !parent.deadline) parent.deadline = detectedDue;
          runTrackedSpawn(newChildId, layer, () => appendBalancedChild(layer, parent, newChildId, undefined, boxes, side));
        })
      );
      beginNewCardEdit(newChildId);
    },
    [beginNewCardEdit, measureCurrentLayerBoxes, mutateBoard, path, runTrackedSpawn]
  );

  const handleToggleReadCheckbox = useCallback(
    (nodeId: string, nextHtml: string) => {
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          const target = layer.nodes.find((n) => n.id === nodeId);
          if (target) {
            target.html = nextHtml;
            target.title = extractTitleFromHtml(nextHtml, t("common.untitled"));
          }
        })
      );
    },
    [mutateBoard, path]
  );

  const handleCommitMoveNodes = useCallback(
    (positions: Map<string, Point>, frameAssignments?: Map<string, string | null>) => {
      if (positions.size === 0) return;
      const boxes = measureCurrentLayerBoxes();
      const deposited: { nodeId: string; frameTitle: string }[] = [];
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          if (frameAssignments && frameAssignments.size > 0) materializeImplicitFrameIds(layer, boxes);
          const frameById = new Map((layer.frames ?? []).map((f) => [f.id, f]));
          layer.nodes.forEach((n) => {
            const p = positions.get(n.id);
            if (p) { n.x = p.x; n.y = p.y; }
            if (frameAssignments && frameAssignments.has(n.id)) {
              const nextFrameId = frameAssignments.get(n.id);
              const prevFrameId = n.frameId;
              if (nextFrameId) {
                n.frameId = nextFrameId;
                const tf = frameById.get(nextFrameId);
                if (tf?.collapsed && prevFrameId !== nextFrameId) {
                  depositNodeIntoCollapsedFrame(layer, n, tf, boxes);
                  deposited.push({ nodeId: n.id, frameTitle: tf.title || t("common.stage") });
                }
              } else {
                delete n.frameId;
              }
            }
          });
          expandStageFramesAndSeparate(layer, boxes);
        })
      );
      if (deposited.length > 0) {
        const hiddenIds = new Set(deposited.map((d) => d.nodeId));
        setSelectedIds((prev) => {
          const next = new Set(Array.from(prev).filter((id) => !hiddenIds.has(id)));
          return next.size === prev.size ? prev : next;
        });
        showToast(t("toast.depositedIntoFrame", { frame: deposited[0].frameTitle }), { undo: true });
      }
    },
    [measureCurrentLayerBoxes, mutateBoard, path, setSelectedIds, showToast]
  );

  const handleRenameFocalTitle = useCallback(
    (nextTitle: string) => {
      const clean = nextTitle.trim();
      if (!clean || path.length === 0) return;
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (_layer, parentNode) => {
          if (!parentNode) return;
          parentNode.title = clean;
          parentNode.html = replaceCardHeadlineHtml(parentNode.html, clean);
        })
      );
    },
    [mutateBoard, path]
  );

  const handleDeleteNodes = useCallback(
    (ids: string[], opts?: { silent?: boolean }) => {
      if (ids.length === 0) return;
      const kill = new Set(ids);
      let descendantCount = 0;
      let firstTitle = "";
      const curBoard = boardRef.current;
      if (curBoard) {
        const chain = resolveLayerChain(curBoard, path);
        const curNodes = chain[chain.length - 1]?.layer.nodes ?? [];
        const targets = curNodes.filter((n) => kill.has(n.id));
        firstTitle = targets[0]?.title || "";
        for (const t of targets) descendantCount += countDescendantCards(t);
      }

      const boxes = measureCurrentLayerBoxes();
      mutateBoard((prev) =>
        updateLayerAtPath(prev, path, (layer) => {
          deleteNodesPreservingTrees(layer, kill, boxes);
        })
      );
      setSelectedIds(new Set());
      if (spotlightNodeId && kill.has(spotlightNodeId)) {
        setSpotlightNodeId(null);
        preSpotlightVpRef.current = null;
      }
      if (!opts?.silent) {
        if (descendantCount > 0) {
          const label = ids.length === 1 && firstTitle ? `"${firstTitle}"` : t("common.cardCount", { count: ids.length });
          showToast(t("toast.deletedWithChildren", { label, descendants: descendantCount }), { undo: true });
        } else if (ids.length > 1) {
          showToast(t("toast.deletedCards", { count: ids.length }), { undo: true });
        } else {
          showToast(firstTitle ? t("toast.deletedNamed", { title: firstTitle }) : t("toast.deletedCard"), { undo: true });
        }
      }
    },
    [boardRef, measureCurrentLayerBoxes, mutateBoard, path, preSpotlightVpRef, setSelectedIds, setSpotlightNodeId, showToast, spotlightNodeId]
  );

  const handleCreateCardPlain = useCallback(
    (wx: number, wy: number) => createCardAt(wx, wy),
    [createCardAt]
  );

  return {
    createCardAt, handleCreateCardPlain, spawnCardBelow, handleQuickAddCard, handleCommitEdit, handleCancelEdit,
    spawnBranchFrom, spawnFromPort, spawnSiblingAfter, handleTabBranch, handleToggleReadCheckbox,
    handleCommitMoveNodes, handleRenameFocalTitle, handleDeleteNodes,
  };
}
