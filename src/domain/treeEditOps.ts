import type { CanvasLayer, CardNode, EdgeItem } from "../../shared/types.js";
import {
  DEFAULT_CARD_BOX,
  LAYOUT_ROW_GAP,
  resolveCardBox,
  sanitizeLayerOwnership,
  type CardBoxSize,
} from "./cardBox.js";
import { expandStageFramesToFit } from "./layerGeometry.js";
import { getFoldedSubtreeIdsForNodes, pruneStaleNodeCollapsed, resolveNodeFoldState } from "./nodeFold.js";
import { expandStageFramesAndSeparate } from "./spatialSeparation.js";
import { detectStructuralTree, layoutPureTree } from "./treeLayout.js";

/**
 * Single-track node deletion that gracefully preserves tree continuity:
 * - If a deleted middle node M had a single surviving ancestor P and outgoing children C...,
 *   splices P -> C... cleanly in `layer.edges` without duplicates or cycles.
 * - If P's resulting connected component is a pure directed tree, re-aligns it anchored to its root
 *   so promoted children slide into M's exact slot at 0px left/right-edge delta.
 */
export function deleteNodesPreservingTrees(
  layer: CanvasLayer,
  killIds: ReadonlySet<string>,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>
): void {
  if (killIds.size === 0) return;
  const beforeMap = new Map(layer.nodes.map((n) => [n.id, n]));

  // Build incoming / outgoing adjacency before deletion
  const incomingOf = new Map<string, EdgeItem[]>();
  const outgoingOf = new Map<string, EdgeItem[]>();
  for (const e of layer.edges) {
    if (e.from === e.to) continue;
    const inList = incomingOf.get(e.to);
    if (inList) inList.push(e);
    else incomingOf.set(e.to, [e]);
    const outList = outgoingOf.get(e.from);
    if (outList) outList.push(e);
    else outgoingOf.set(e.from, [e]);
  }

  // Climb through consecutive deleted single-parent nodes to find the nearest surviving ancestor
  const findSurvivingAncestor = (startId: string): { ancestorId: string; slotY: number } | null => {
    const seen = new Set<string>([startId]);
    let cur = startId;
    let slotY = beforeMap.get(startId)?.y ?? 0;
    while (killIds.has(cur)) {
      const ins = (incomingOf.get(cur) ?? []).filter((e) => !seen.has(e.from));
      if (ins.length !== 1) return null;
      const prev = ins[0].from;
      seen.add(prev);
      if (!killIds.has(prev)) {
        return { ancestorId: prev, slotY };
      }
      slotY = beforeMap.get(prev)?.y ?? slotY;
      cur = prev;
    }
    return null;
  };

  const splicedPairs = new Set<string>();
  const existingKeptPairs = new Set<string>();
  const keptEdges: EdgeItem[] = [];
  for (const e of layer.edges) {
    if (!killIds.has(e.from) && !killIds.has(e.to)) {
      keptEdges.push(e);
      existingKeptPairs.add(`${e.from}->${e.to}`);
    }
  }

  const touchedParentIds = new Set<string>();
  for (const deletedId of killIds) {
    const anc = findSurvivingAncestor(deletedId);
    if (!anc) continue;
    const outs = outgoingOf.get(deletedId) ?? [];
    for (const oe of outs) {
      if (killIds.has(oe.to) || oe.to === anc.ancestorId) continue;
      const key = `${anc.ancestorId}->${oe.to}`;
      if (existingKeptPairs.has(key) || splicedPairs.has(key)) continue;
      splicedPairs.add(key);
      keptEdges.push({
        id: oe.id,
        from: anc.ancestorId,
        to: oe.to,
        ...(oe.label ? { label: oe.label } : {}),
        ...(oe.dashed ? { dashed: true } : {}),
        ...(oe.routing ? { routing: oe.routing } : {}),
      });
      // Seed promoted child's Y near its deleted parent's exact slot so pure-tree layout preserves reading order
      const childNode = beforeMap.get(oe.to);
      const deletedNode = beforeMap.get(deletedId);
      if (childNode && deletedNode) {
        const deltaY = childNode.y - deletedNode.y;
        childNode.y = Math.round(anc.slotY + deltaY * 0.05);
      }
      touchedParentIds.add(anc.ancestorId);
    }
  }

  layer.nodes = layer.nodes.filter((n) => !killIds.has(n.id));
  layer.edges = keptEdges;
  sanitizeLayerOwnership(layer);
  pruneStaleNodeCollapsed(layer);

  // Re-align any touched pure-tree component cleanly anchored to its root
  const alignedRoots = new Set<string>();
  const nodeMap = new Map(layer.nodes.map((n) => [n.id, n]));
  const sizeById = (id: string): CardBoxSize => {
    const n = nodeMap.get(id);
    return n ? resolveCardBox(n, measuredSizes) : DEFAULT_CARD_BOX;
  };

  const postFold = resolveNodeFoldState(layer);
  for (const pid of touchedParentIds) {
    if (!nodeMap.has(pid) || postFold.hiddenNodeIds.has(pid)) continue;
    const ids = new Set<string>([pid]);
    const queue = [pid];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const e of layer.edges) {
        if (e.from === cur && nodeMap.has(e.to) && !postFold.hiddenNodeIds.has(e.to) && !ids.has(e.to)) {
          ids.add(e.to);
          queue.push(e.to);
        } else if (e.to === cur && nodeMap.has(e.from) && !postFold.hiddenNodeIds.has(e.from) && !ids.has(e.from)) {
          ids.add(e.from);
          queue.push(e.from);
        }
      }
    }
    const comp = layer.nodes.filter((n) => ids.has(n.id));
    const compEdges = layer.edges.filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
    const tree = detectStructuralTree(comp, compEdges, sizeById);
    if (!tree || alignedRoots.has(tree.rootId)) continue;
    alignedRoots.add(tree.rootId);
    const root = nodeMap.get(tree.rootId)!;
    const origX = root.x;
    const origY = root.y;
    const foldedRootsBefore = new Map<string, { x: number; y: number }>();
    for (const n of comp) {
      if (postFold.statsByCollapsedId.has(n.id)) foldedRootsBefore.set(n.id, { x: n.x, y: n.y });
    }
    const laid = layoutPureTree(tree, sizeById);
    const laidRoot = laid.positions.get(tree.rootId) ?? { x: 0, y: 0 };
    const dx = origX - laidRoot.x;
    const dy = origY - laidRoot.y;
    for (const n of comp) {
      const p = laid.positions.get(n.id);
      if (p) {
        n.x = Math.round(p.x + dx);
        n.y = Math.round(p.y + dy);
      }
    }
    for (const [fid, beforePos] of foldedRootsBefore) {
      const movedRoot = nodeMap.get(fid);
      if (!movedRoot) continue;
      const rdx = movedRoot.x - beforePos.x;
      const rdy = movedRoot.y - beforePos.y;
      if (rdx === 0 && rdy === 0) continue;
      for (const hid of postFold.statsByCollapsedId.get(fid)?.hiddenIds ?? []) {
        const hn = nodeMap.get(hid);
        if (hn) {
          hn.x = Math.round(hn.x + rdx);
          hn.y = Math.round(hn.y + rdy);
        }
      }
    }
  }

  expandStageFramesToFit(layer, measuredSizes);
}

/**
 * Cleanly align ANY multi-selected group of 2+ cards along their dominant axis
 * using real measured card dimensions with zero overlap.
 */
export function alignNodesCleanly(
  layer: CanvasLayer,
  nodeIds: string[],
  measuredSizes?: ReadonlyMap<string, CardBoxSize>
): "horizontal" | "vertical" | null {
  if (nodeIds.length < 2) return null;
  const idSet = new Set(nodeIds);
  const targets = layer.nodes.filter((n) => idSet.has(n.id));
  if (targets.length < 2) return null;

  const sizeOf = (n: CardNode): CardBoxSize => resolveCardBox(n, measuredSizes);
  const foldedCarry = getFoldedSubtreeIdsForNodes(layer, targets.map((n) => n.id));
  const nodeById = new Map(layer.nodes.map((n) => [n.id, n]));
  const rootBefore = new Map<string, { x: number; y: number }>();
  for (const rid of foldedCarry.keys()) {
    const rn = nodeById.get(rid);
    if (rn) rootBefore.set(rid, { x: rn.x, y: rn.y });
  }
  const shiftCarriedSubtrees = () => {
    for (const [rid, hiddenIds] of foldedCarry) {
      const before = rootBefore.get(rid);
      const after = nodeById.get(rid);
      if (!before || !after) continue;
      const dx = after.x - before.x;
      const dy = after.y - before.y;
      if (dx === 0 && dy === 0) continue;
      for (const hid of hiddenIds) {
        const hn = nodeById.get(hid);
        if (hn) {
          hn.x = Math.round(hn.x + dx);
          hn.y = Math.round(hn.y + dy);
        }
      }
    }
  };
  const xs = targets.map((n) => n.x);
  const ys = targets.map((n) => n.y);
  const spanX = Math.max(...xs) - Math.min(...xs);
  const spanY = Math.max(...ys) - Math.min(...ys);

  if (spanX > spanY) {
    const avgCenterY = Math.round(
      targets.reduce((a, n) => a + n.y + sizeOf(n).h / 2, 0) / targets.length
    );
    const sorted = [...targets].sort((a, b) => a.x - b.x);
    const gapX = 32;
    let prevRight = sorted[0].x + sizeOf(sorted[0]).w;
    sorted.forEach((n, idx) => {
      const box = sizeOf(n);
      n.y = Math.round(avgCenterY - box.h / 2);
      if (idx === 0) {
        prevRight = n.x + box.w;
      } else {
        const minAllowedLeft = prevRight + gapX;
        if (n.x < minAllowedLeft) n.x = Math.round(minAllowedLeft);
        prevRight = n.x + box.w;
      }
    });
    shiftCarriedSubtrees();
    expandStageFramesAndSeparate(layer, measuredSizes);
    return "horizontal";
  }

  const alignLeftX = Math.round(Math.min(...xs));
  const sorted = [...targets].sort((a, b) => a.y - b.y);
  let prevBottom = sorted[0].y + sizeOf(sorted[0]).h;
  sorted.forEach((n, idx) => {
    const box = sizeOf(n);
    n.x = alignLeftX;
    if (idx === 0) {
      prevBottom = n.y + box.h;
    } else {
      n.y = Math.round(prevBottom + LAYOUT_ROW_GAP);
      prevBottom = n.y + box.h;
    }
  });
  shiftCarriedSubtrees();
  expandStageFramesAndSeparate(layer, measuredSizes);
  return "vertical";
}
