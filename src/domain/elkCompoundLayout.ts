import type { ElkExtendedEdge, ElkNode } from "elkjs/lib/elk.bundled.js";
import type { CanvasLayer, CardNode } from "../../shared/types.js";
import {
  getStageFramePadTop,
  isStageFrameUntitled,
  LAYOUT_COL_GAP,
  LAYOUT_COMPONENT_GAP,
  LAYOUT_ROW_GAP,
  STAGE_FRAME_MIN_H,
  STAGE_FRAME_MIN_W,
  STAGE_FRAME_PAD_BOTTOM,
  STAGE_FRAME_PAD_X,
  type CardBoxSize,
} from "./cardBox.js";
import {
  buildFrameMap,
  computeFoldedFrameSize,
  computeStageFrameStats,
  getChildFrameIds,
  getFrameDescendantIds,
  getFrameSubtreeFrameIds,
  isFrameHiddenByAncestor,
  sortFramesParentFirst,
} from "./frameTree.js";
import type { LayoutEdge } from "./layoutComponents.js";
import {
  alignColumnsBySlab,
  getElk,
  sortEdgesReadingOrder,
  sortNodesReadingOrder,
  STAGE_NODE_PREFIX,
  type PlacedItem,
} from "./elkLayout.js";

/**
 * Determine whether a full-layer layout should use ELK native compound StageFrame layout:
 * - Any 2-layer nested frames exist, OR
 * - Explicit stage membership override (AI plan compilation / Web AI generation), OR
 * - >= 2 non-empty frames where edges connect across frame boundaries.
 */
export function shouldUseCompoundStageLayout(
  layer: CanvasLayer,
  frameMembers: ReadonlyMap<string, string[]> = new Map(),
  directedEdges: ReadonlyArray<LayoutEdge> = [],
  hasExplicitStageMembers = false
): boolean {
  const frames = sortFramesParentFirst(layer.frames);
  const frameById = buildFrameMap(frames);
  if (frames.length === 0) return false;
  if (frames.some((f) => Boolean(f.parentFrameId && frameById.has(f.parentFrameId)))) return true;
  const nonEmptyFrames = frames.filter((f) => (frameMembers.get(f.id)?.length ?? 0) > 0 || Boolean(f.collapsed));
  if (nonEmptyFrames.length === 0) return false;
  if (hasExplicitStageMembers) return true;
  if (nonEmptyFrames.length < 2) return false;

  const nodeToFrame = new Map<string, string>();
  for (const f of nonEmptyFrames) {
    for (const id of frameMembers.get(f.id) ?? []) {
      if (!nodeToFrame.has(id)) nodeToFrame.set(id, f.id);
    }
  }
  const hasSolid = directedEdges.some((e) => !e.dashed);
  for (const e of directedEdges) {
    if (hasSolid && e.dashed) continue;
    const fFrom = nodeToFrame.get(e.from);
    const fTo = nodeToFrame.get(e.to);
    if (fFrom && fTo && fFrom !== fTo) return true;
  }
  return false;
}

export interface CompoundStageLayoutResult {
  positions: Map<string, { x: number; y: number }>;
  frameRects: Map<string, { x: number; y: number; w: number; h: number }>;
}

/**
 * Native ELK compound-node StageFrame layout:
 * - Expanded StageFrames become ELK compound containers (supporting 2-layer nesting).
 * - Manually collapsed StageFrames act as rigid leaf blocks at their exact folded size, with
 *   proxy edges rerouted to the collapsed block and hidden interior cards translated rigidly.
 */
export async function layoutCompoundStagesWithElk(
  layer: CanvasLayer,
  scopeNodes: CardNode[],
  frameMembers: ReadonlyMap<string, string[]>,
  directedEdges: ReadonlyArray<LayoutEdge>,
  sizeOf: (id: string) => CardBoxSize
): Promise<CompoundStageLayoutResult> {
  const elk = await getElk();
  const nodeMap = new Map(scopeNodes.map((n) => [n.id, n]));
  const claimedIds = new Set<string>();
  const stageChildren: ElkNode[] = [];
  const stageIdByElkId = new Map<string, string>();
  const collapsedFrameIds = new Set<string>();
  const hiddenNodeToCollapsedElkId = new Map<string, string>();
  const hiddenFrameIds = new Set<string>();

  const stageMinSize = `(${STAGE_FRAME_MIN_W},${STAGE_FRAME_MIN_H})`;
  const frames = sortFramesParentFirst(layer.frames);
  const frameById = buildFrameMap(frames);
  const directByFrame = new Map<string, CardNode[]>();
  for (const f of frames) {
    const raw = (frameMembers.get(f.id) ?? []).filter((id) => nodeMap.has(id) && !claimedIds.has(id));
    for (const id of raw) claimedIds.add(id);
    directByFrame.set(f.id, sortNodesReadingOrder(raw.map((id) => nodeMap.get(id)!).filter(Boolean)));
  }

  const hasContent = (fid: string): boolean => {
    const f = frameById.get(fid);
    if (!f) return false;
    if (f.collapsed || (f.parentFrameId && frameById.has(f.parentFrameId))) return true;
    return (directByFrame.get(fid)?.length ?? 0) > 0 || getChildFrameIds(fid, frames).some(hasContent);
  };

  const buildElkStage = (f: (typeof frames)[number]): ElkNode | null => {
    if (!hasContent(f.id) || isFrameHiddenByAncestor(f.id, frameById)) return null;
    const elkStageId = `${STAGE_NODE_PREFIX}${f.id}`;
    stageIdByElkId.set(elkStageId, f.id);

    if (f.collapsed) {
      collapsedFrameIds.add(f.id);
      const subtreeFids = getFrameSubtreeFrameIds(f.id, frames);
      for (const descFid of getFrameDescendantIds(f.id, frames)) hiddenFrameIds.add(descFid);
      for (const sid of subtreeFids) {
        for (const n of directByFrame.get(sid) ?? []) {
          hiddenNodeToCollapsedElkId.set(n.id, elkStageId);
        }
      }
      const sz = computeFoldedFrameSize(computeStageFrameStats(layer, f.id), isStageFrameUntitled(f));
      return { id: elkStageId, width: sz.w, height: sz.h };
    }

    const children: ElkNode[] = [];
    for (const cid of getChildFrameIds(f.id, frames)) {
      const cf = frameById.get(cid);
      const built = cf ? buildElkStage(cf) : null;
      if (built) children.push(built);
    }
    for (const n of directByFrame.get(f.id) ?? []) {
      const s = sizeOf(n.id);
      children.push({ id: n.id, width: s.w, height: s.h });
    }
    const padTop = getStageFramePadTop(f);
    return {
      id: elkStageId,
      layoutOptions: {
        "elk.padding": `[top=${padTop},left=${STAGE_FRAME_PAD_X},bottom=${STAGE_FRAME_PAD_BOTTOM},right=${STAGE_FRAME_PAD_X}]`,
        "elk.nodeSize.constraints": "MINIMUM_SIZE",
        "elk.nodeSize.minimum": stageMinSize,
        "elk.layered.spacing.nodeNodeBetweenLayers": String(LAYOUT_COL_GAP),
        "elk.spacing.nodeNode": String(LAYOUT_ROW_GAP),
        "elk.spacing.componentComponent": String(LAYOUT_ROW_GAP),
      },
      children,
    };
  };

  for (const f of frames) {
    if (f.parentFrameId && frameById.has(f.parentFrameId)) continue;
    const built = buildElkStage(f);
    if (built) stageChildren.push(built);
  }

  const looseNodes = sortNodesReadingOrder(scopeNodes.filter((n) => !claimedIds.has(n.id)));
  const rootChildren: ElkNode[] = [
    ...stageChildren,
    ...looseNodes.map((n) => {
      const s = sizeOf(n.id);
      return { id: n.id, width: s.w, height: s.h };
    }),
  ];

  const sortedEdges = sortEdgesReadingOrder(directedEdges, nodeMap);
  const elkEdges: ElkExtendedEdge[] = [];
  const seenElkEdge = new Set<string>();
  for (const e of sortedEdges) {
    const src = hiddenNodeToCollapsedElkId.get(e.from) ?? e.from;
    const dst = hiddenNodeToCollapsedElkId.get(e.to) ?? e.to;
    if (src === dst) continue;
    const key = `${src}->${dst}`;
    if (seenElkEdge.has(key)) continue;
    seenElkEdge.add(key);
    elkEdges.push({ id: `ce-${elkEdges.length}`, sources: [src], targets: [dst] });
  }

  const graph: ElkNode = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      "elk.layered.layering.strategy": "LONGEST_PATH_SOURCE",
      "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
      "elk.layered.crossingMinimization.forceNodeModelOrder": "true",
      "elk.layered.cycleBreaking.strategy": "GREEDY_MODEL_ORDER",
      "elk.layered.spacing.nodeNodeBetweenLayers": String(LAYOUT_COL_GAP),
      "elk.spacing.nodeNode": String(LAYOUT_ROW_GAP),
      "elk.spacing.componentComponent": String(LAYOUT_COMPONENT_GAP),
      "elk.spacing.edgeNode": "24",
      "elk.spacing.edgeEdge": "16",
    },
    children: rootChildren,
    edges: elkEdges,
  };

  const laid = await elk.layout(graph);
  const rawPositions = new Map<string, { x: number; y: number }>();
  const rawFrames = new Map<string, { x: number; y: number; w: number; h: number }>();

  const extractStage = (node: ElkNode, ox: number, oy: number) => {
    const fx = ox + (node.x ?? 0);
    const fy = oy + (node.y ?? 0);
    const stageId = stageIdByElkId.get(node.id)!;
    const f = frameById.get(stageId);

    if (f && collapsedFrameIds.has(stageId)) {
      const w = Math.round(node.width ?? f.w);
      const h = Math.round(node.height ?? f.h);
      const dx = fx - f.x;
      const dy = fy - f.y;
      for (const sid of getFrameSubtreeFrameIds(stageId, frames)) {
        for (const n of directByFrame.get(sid) ?? []) {
          rawPositions.set(n.id, { x: n.x + dx, y: n.y + dy });
        }
        if (sid !== stageId) {
          const df = frameById.get(sid);
          if (df) rawFrames.set(sid, { x: df.x + dx, y: df.y + dy, w: df.w, h: df.h });
        }
      }
      const rect = { x: fx, y: fy, w, h };
      rawFrames.set(stageId, rect);
      return rect;
    }

    const innerPlaced: PlacedItem[] = [];
    let maxInnerR = 0;
    let maxInnerB = 0;
    for (const k of node.children ?? []) {
      if (stageIdByElkId.has(k.id)) {
        const cr = extractStage(k, fx, fy);
        maxInnerR = Math.max(maxInnerR, cr.x + cr.w - fx);
        maxInnerB = Math.max(maxInnerB, cr.y + cr.h - fy);
      } else {
        const s = sizeOf(k.id);
        innerPlaced.push({
          id: k.id,
          x: k.x ?? STAGE_FRAME_PAD_X,
          y: k.y ?? getStageFramePadTop(f),
          w: s.w,
          h: s.h,
          origY: nodeMap.get(k.id)?.y ?? 0,
        });
      }
    }
    if (innerPlaced.length > 0) {
      alignColumnsBySlab(innerPlaced, "RIGHT");
      for (const it of innerPlaced) {
        rawPositions.set(it.id, { x: fx + it.x, y: fy + it.y });
        maxInnerR = Math.max(maxInnerR, it.x + it.w);
        maxInnerB = Math.max(maxInnerB, it.y + it.h);
      }
    }
    const rect = {
      x: fx,
      y: fy,
      w: Math.max(STAGE_FRAME_MIN_W, node.width ?? 0, maxInnerR + STAGE_FRAME_PAD_X),
      h: Math.max(STAGE_FRAME_MIN_H, node.height ?? 0, maxInnerB + STAGE_FRAME_PAD_BOTTOM),
    };
    rawFrames.set(stageId, rect);
    return rect;
  };

  for (const child of laid.children ?? []) {
    if (stageIdByElkId.has(child.id)) extractStage(child, 0, 0);
    else rawPositions.set(child.id, { x: child.x ?? 0, y: child.y ?? 0 });
  }

  let minLeft = Infinity;
  let minTop = Infinity;
  for (const [id, pos] of rawPositions) {
    if (hiddenNodeToCollapsedElkId.has(id)) continue;
    minLeft = Math.min(minLeft, pos.x);
    minTop = Math.min(minTop, pos.y);
  }
  for (const [fid, rect] of rawFrames) {
    if (hiddenFrameIds.has(fid)) continue;
    minLeft = Math.min(minLeft, rect.x);
    minTop = Math.min(minTop, rect.y);
  }
  if (!Number.isFinite(minLeft)) minLeft = 0;
  if (!Number.isFinite(minTop)) minTop = 0;

  const positions = new Map<string, { x: number; y: number }>();
  for (const [id, pos] of rawPositions) {
    positions.set(id, { x: Math.round(pos.x - minLeft), y: Math.round(pos.y - minTop) });
  }
  const frameRects = new Map<string, { x: number; y: number; w: number; h: number }>();
  for (const [id, rect] of rawFrames) {
    frameRects.set(id, {
      x: Math.round(rect.x - minLeft),
      y: Math.round(rect.y - minTop),
      w: Math.round(rect.w),
      h: Math.round(rect.h),
    });
  }
  return { positions, frameRects };
}
