import type { CanvasLayer, CardNode } from "../../shared/types.js";
import {
  DEFAULT_CARD_BOX,
  estimateCardBox,
  getStageFramePadTop,
  LAYOUT_COL_GAP,
  LAYOUT_COMPONENT_GAP,
  LAYOUT_COMPONENT_GAP_X,
  LAYOUT_ROW_GAP,
  LAYOUT_SUBTREE_EXTRA_GAP,
  resolveCardBox,
  STAGE_FRAME_MIN_H,
  STAGE_FRAME_MIN_W,
  STAGE_FRAME_PAD_BOTTOM,
  STAGE_FRAME_PAD_X,
  type CardBoxSize,
} from "./cardBox.js";
import {
  computeOrigBounds,
  layoutIsolatedGrid,
  packBlocksSpatially,
  type LayoutBlock,
  type LayoutEdge,
  type LocalLayoutResult,
} from "./layoutComponents.js";
import { detectStructuralTree, layoutPureTree } from "./treeLayout.js";
import { detectBilateralHub, layoutBilateralHub } from "./bilateralLayout.js";
import {
  ElkUnavailableError,
  layoutDagWithElk,
} from "./elkLayout.js";
import {
  layoutCompoundStagesWithElk,
  shouldUseCompoundStageLayout,
} from "./elkCompoundLayout.js";
import { buildFrameMap, isFrameHiddenByAncestor } from "./frameTree.js";
import { resolveNodeFoldState } from "./nodeFold.js";
import {
  applyPostLayoutClearance,
  buildShellAwareBlock,
  computeLayoutReanchorShift,
  dedupeScopeEdges,
  reconcileEdgeOverridesAfterLayout,
  type NodeCenterSnapshot,
} from "./layoutAnchoring.js";
import {
  collectPinnedScope,
  refitAffectedStageFrames,
  resolvePinnedFrameCollisions,
  snapshotFrameMembers,
} from "./pinnedFrameLayout.js";

export {
  DEFAULT_CARD_BOX,
  ElkUnavailableError,
  estimateCardBox,
  LAYOUT_COL_GAP,
  LAYOUT_COMPONENT_GAP,
  LAYOUT_COMPONENT_GAP_X,
  LAYOUT_ROW_GAP,
  LAYOUT_SUBTREE_EXTRA_GAP,
  resolveCardBox,
  type CardBoxSize,
};

async function layoutConnectedSubgraph(
  comp: CardNode[],
  compEdges: ReadonlyArray<LayoutEdge>,
  sizeOf: (id: string) => CardBoxSize,
  frameOf?: (id: string) => string | undefined
): Promise<LocalLayoutResult> {
  // Pure directed trees (including solid spanning trees with overlaid dashed references) stay synchronous
  const tree = detectStructuralTree(comp, compEdges, sizeOf, undefined, frameOf);
  if (tree) {
    return layoutPureTree(tree, sizeOf);
  }
  // Bilateral non-tree hub graphs (cycles, diamonds, cross-links around a center hub) preserve both sides
  const bilateral = detectBilateralHub(comp, compEdges, sizeOf);
  if (bilateral) {
    return layoutBilateralHub(bilateral, sizeOf, frameOf);
  }
  return layoutDagWithElk(comp, compEdges, sizeOf);
}

/** Decompose a set of nodes + internal edges into connected components + isolated cards and lay each out */
async function buildBlocksForSubset(
  nodes: CardNode[],
  directedEdges: ReadonlyArray<LayoutEdge>,
  sizeOf: (id: string) => CardBoxSize,
  frameOf?: (id: string) => string | undefined
): Promise<LayoutBlock[]> {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const undirected = new Map<string, Set<string>>();
  for (const n of nodes) undirected.set(n.id, new Set());
  for (const e of directedEdges) {
    if (!nodeMap.has(e.from) || !nodeMap.has(e.to)) continue;
    undirected.get(e.from)!.add(e.to);
    undirected.get(e.to)!.add(e.from);
  }

  const visited = new Set<string>();
  const connectedComps: CardNode[][] = [];
  const isolated: CardNode[] = [];

  for (const n of nodes) {
    if (visited.has(n.id)) continue;
    const comp: CardNode[] = [];
    const queue = [n.id];
    visited.add(n.id);
    while (queue.length > 0) {
      const id = queue.shift()!;
      const node = nodeMap.get(id);
      if (node) comp.push(node);
      for (const nb of undirected.get(id) ?? []) {
        if (!visited.has(nb)) {
          visited.add(nb);
          queue.push(nb);
        }
      }
    }
    if (comp.length >= 2) connectedComps.push(comp);
    else if (comp.length === 1) isolated.push(comp[0]);
  }

  const blocks: LayoutBlock[] = [];
  for (const comp of connectedComps) {
    const compIds = new Set(comp.map((n) => n.id));
    const compEdges = directedEdges.filter((e) => compIds.has(e.from) && compIds.has(e.to));
    const res = await layoutConnectedSubgraph(comp, compEdges, sizeOf, frameOf);
    blocks.push(buildShellAwareBlock(comp, res, sizeOf, frameOf));
  }

  if (isolated.length > 0) {
    const res = layoutIsolatedGrid(isolated, sizeOf, connectedComps.length > 0);
    blocks.push(buildShellAwareBlock(isolated, res, sizeOf, frameOf));
  }

  return blocks;
}

/**
 * Automatically arrange cards into a clean, non-overlapping layout:
 * - Pure directed trees run synchronously via bottom-up subtree centering (zero elkjs load, 100% offline)
 * - General DAGs, cycles & multi-stage compound StageFrames run via lazy-loaded elkjs layered layout
 * - Preserves 2D side-by-side spatial zoning across independent components and self-contained StageFrames
 * - When `targetIds` is provided (partial/local layout), rearranges ONLY the selected cards anchored in place
 */
export async function autoLayoutLayer(
  layer: CanvasLayer,
  measuredSizes?: ReadonlyMap<string, CardBoxSize>,
  targetIds?: ReadonlySet<string>,
  stageMembersOverride?: ReadonlyMap<string, string[]>
): Promise<boolean> {
  const nodeFold = resolveNodeFoldState(layer);
  const hiddenByFold = nodeFold.hiddenNodeIds;
  const visibleLayerNodes =
    hiddenByFold.size > 0 ? layer.nodes.filter((n) => !hiddenByFold.has(n.id)) : layer.nodes;
  const isPartial = Boolean(targetIds && targetIds.size > 0 && targetIds.size < visibleLayerNodes.length);
  const scopeNodes = isPartial
    ? visibleLayerNodes.filter((n) => targetIds!.has(n.id))
    : visibleLayerNodes;
  if (scopeNodes.length < 2 && !(stageMembersOverride && scopeNodes.length === 1 && (layer.frames?.length ?? 0) > 0)) {
    return false;
  }

  const foldedRootOrigins = new Map<string, { x: number; y: number }>();
  for (const rootId of nodeFold.statsByCollapsedId.keys()) {
    const rn = layer.nodes.find((n) => n.id === rootId);
    if (rn) foldedRootOrigins.set(rootId, { x: rn.x, y: rn.y });
  }

  const allNodeMap = new Map<string, CardNode>();
  const sizeMap = new Map<string, CardBoxSize>();
  const beforeCenters = new Map<string, NodeCenterSnapshot>();
  for (const n of layer.nodes) {
    const box = resolveCardBox(n, measuredSizes);
    allNodeMap.set(n.id, n);
    sizeMap.set(n.id, box);
    beforeCenters.set(n.id, {
      cx: n.x + box.w / 2,
      cy: n.y + box.h / 2,
      hw: box.w / 2,
      hh: box.h / 2,
    });
  }
  const sizeOf = (id: string): CardBoxSize => {
    const cached = sizeMap.get(id);
    if (cached) return cached;
    const node = allNodeMap.get(id);
    return node ? estimateCardBox(node) : DEFAULT_CARD_BOX;
  };
  const origScopeIdSet = new Set(scopeNodes.map((n) => n.id));

  const rawFrameMembers = snapshotFrameMembers(layer, allNodeMap, sizeOf, stageMembersOverride);
  const frameMembers = new Map<string, string[]>();
  for (const [fid, members] of rawFrameMembers) {
    const visibleMembers = hiddenByFold.size > 0 ? members.filter((id) => !hiddenByFold.has(id)) : members;
    if (visibleMembers.length > 0) frameMembers.set(fid, visibleMembers);
  }

  const { pinnedFrameIds, pinnedNodeIds } = collectPinnedScope(
    layer,
    isPartial,
    frameMembers,
    origScopeIdSet
  );
  const layoutNodes =
    !isPartial && pinnedNodeIds.size > 0
      ? scopeNodes.filter((n) => !pinnedNodeIds.has(n.id))
      : scopeNodes;
  if (layoutNodes.length === 0) return false;
  if (
    layoutNodes.length < 2 &&
    !(stageMembersOverride && layoutNodes.length === 1 && (layer.frames?.length ?? 0) > 0)
  ) {
    if (!isPartial && pinnedFrameIds.size > 0) {
      return resolvePinnedFrameCollisions(layer, pinnedFrameIds, (n) => sizeOf(n.id), frameMembers);
    }
    return false;
  }

  const scopeIdSet = new Set(layoutNodes.map((n) => n.id));
  const activeFrameMembers = new Map<string, string[]>();
  for (const [fid, members] of frameMembers) {
    if (!isPartial && pinnedFrameIds.has(fid)) continue;
    activeFrameMembers.set(fid, members);
  }
  const activeLayerForCompound: CanvasLayer =
    !isPartial && pinnedFrameIds.size > 0
      ? { ...layer, frames: (layer.frames ?? []).filter((f) => !pinnedFrameIds.has(f.id)) }
      : layer;

  const origBounds = computeOrigBounds(layoutNodes, sizeOf);
  const directedEdges = dedupeScopeEdges(layer.edges, scopeIdSet, nodeFold.foldedRootByHiddenId);

  // Build node -> frame lookup from explicit/inferred frameMembers for shell-aware tree & block sizing
  const frameByNode = new Map<string, string>();
  for (const [fid, members] of activeFrameMembers) {
    for (const id of members) {
      if (!frameByNode.has(id)) frameByNode.set(id, fid);
    }
  }
  const frameOf = frameByNode.size > 0 ? (id: string) => frameByNode.get(id) : undefined;

  let placed: Map<string, { x: number; y: number }>;
  let compoundFrameRects: Map<string, { x: number; y: number; w: number; h: number }> | null = null;
  if (
    !isPartial &&
    shouldUseCompoundStageLayout(
      activeLayerForCompound,
      activeFrameMembers,
      directedEdges,
      Boolean(stageMembersOverride)
    )
  ) {
    const compound = await layoutCompoundStagesWithElk(
      activeLayerForCompound,
      layoutNodes,
      activeFrameMembers,
      directedEdges,
      sizeOf
    );
    placed = compound.positions;
    compoundFrameRects = compound.frameRects;
  } else {
    const blocks: LayoutBlock[] = [];
    const claimedNodeIds = new Set<string>();

    // During full-layer layout, keep EVERY self-contained unlocked StageFrame cohesive & padded
    if (!isPartial && (layer.frames?.length ?? 0) > 0) {
      for (const f of layer.frames ?? []) {
        if (pinnedFrameIds.has(f.id) || f.collapsed || isFrameHiddenByAncestor(f.id, buildFrameMap(layer.frames))) continue;
        const members = activeFrameMembers.get(f.id);
        if (!members || members.length === 0) continue;
        if (members.some((id) => claimedNodeIds.has(id))) continue;
        const memberSet = new Set(members);
        const hasExternalEdge = directedEdges.some(
          (e) => memberSet.has(e.from) !== memberSet.has(e.to)
        );
        if (hasExternalEdge) continue;

        const memberNodes = members
          .map((id) => allNodeMap.get(id))
          .filter((n): n is CardNode => Boolean(n));
        const internalEdges = directedEdges.filter(
          (e) => memberSet.has(e.from) && memberSet.has(e.to)
        );
        const innerBlocks = await buildBlocksForSubset(memberNodes, internalEdges, sizeOf);
        const packedInner = packBlocksSpatially(innerBlocks);
        const b = computeOrigBounds(memberNodes, sizeOf);

        const padTop = getStageFramePadTop(f);
        blocks.push({
          origMinX: Math.min(f.x, b.minX - STAGE_FRAME_PAD_X),
          origMaxX: Math.max(f.x + f.w, b.maxX + STAGE_FRAME_PAD_X),
          origMinY: Math.min(f.y, b.minY - padTop),
          origMaxY: Math.max(f.y + f.h, b.maxY + STAGE_FRAME_PAD_BOTTOM),
          width: Math.max(STAGE_FRAME_MIN_W, packedInner.totalW + STAGE_FRAME_PAD_X * 2),
          height: Math.max(
            STAGE_FRAME_MIN_H,
            packedInner.totalH + padTop + STAGE_FRAME_PAD_BOTTOM
          ),
          padLeft: STAGE_FRAME_PAD_X,
          padTop,
          positions: packedInner.placed,
        });
        for (const id of members) claimedNodeIds.add(id);
      }
    }

    const remainingNodes = layoutNodes.filter((n) => !claimedNodeIds.has(n.id));
    if (remainingNodes.length > 0) {
      const remainingIds = new Set(remainingNodes.map((n) => n.id));
      const remainingEdges = directedEdges.filter(
        (e) => remainingIds.has(e.from) && remainingIds.has(e.to)
      );
      blocks.push(...(await buildBlocksForSubset(remainingNodes, remainingEdges, sizeOf, frameOf)));
    }

    placed = packBlocksSpatially(blocks).placed;
  }

  const { shiftX, shiftY } = computeLayoutReanchorShift({
    layer,
    layoutNodes,
    allNodeMap,
    directedEdges,
    placed,
    compoundFrameRects,
    origBounds,
    sizeOf,
    isPartial,
  });

  for (const n of layoutNodes) {
    const pos = placed.get(n.id);
    if (!pos) continue;
    n.x = Math.round(pos.x + shiftX);
    n.y = Math.round(pos.y + shiftY);
  }

  // Translate folded hidden subtrees rigidly right after layout placement — BEFORE post-layout
  // StageFrame/external collision clearance — because spatial separation moves folded subtrees
  // together with their visible roots/frames (preventing double-shift).
  if (foldedRootOrigins.size > 0) {
    for (const [rootId, origPos] of foldedRootOrigins) {
      const rootNode = allNodeMap.get(rootId);
      const stats = nodeFold.statsByCollapsedId.get(rootId);
      if (!rootNode || !stats) continue;
      const dx = rootNode.x - origPos.x;
      const dy = rootNode.y - origPos.y;
      if (dx === 0 && dy === 0) continue;
      for (const hid of stats.hiddenIds) {
        const hn = allNodeMap.get(hid);
        if (hn) {
          hn.x = Math.round(hn.x + dx);
          hn.y = Math.round(hn.y + dy);
        }
      }
    }
  }

  refitAffectedStageFrames(
    layer,
    allNodeMap,
    sizeOf,
    activeFrameMembers,
    scopeIdSet,
    pinnedFrameIds,
    isPartial,
    shiftX,
    shiftY,
    compoundFrameRects
  );

  applyPostLayoutClearance({
    layer,
    layoutNodes,
    scopeIdSet,
    frameByNode,
    frameMembers,
    pinnedFrameIds,
    sizeOf,
    measuredSizes,
    isPartial,
  });

  // Reconcile manual bends & port locks against final post-clearance geometry
  reconcileEdgeOverridesAfterLayout(layer.edges, scopeIdSet, beforeCenters, allNodeMap, sizeOf);

  return true;
}
